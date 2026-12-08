using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Win32;

namespace SnowHalo;

internal sealed class AppUpdates(
    HttpClient? client = null,
    Func<ProxyEndpointSettings>? getProxy = null,
    string? mirrorsFilePath = null,
    string? releasePublicKeyBase64 = null)
{
    private const int ProbeSampleBytes = 256 * 1024;
    private const int ProbeTimeoutMs = 4000;
    private const int ProbeConcurrency = 16;
    private const int MetadataTimeoutMs = 6000;
    private const string ExpectedAlgorithm = "ECDSA-P256-SHA256";

    private static string Metadata(string key) => typeof(AppUpdates).Assembly
        .GetCustomAttributes<AssemblyMetadataAttribute>().Single(attribute => attribute.Key == key).Value!;
    private static readonly Uri Repository = new(Metadata("RepositoryUrl").TrimEnd('/') + "/");

    private static readonly HttpClient OfficialClient = CreatePooledClient(useSystemProxy: true);
    private static readonly HttpClient DirectMirrorClient = CreatePooledClient(useSystemProxy: false);
    private static readonly JsonSerializerOptions MirrorJsonOptions = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) }
    };

    private readonly HttpClient? _injectedClient = client;
    private readonly Func<ProxyEndpointSettings>? _getProxy = getProxy;
    private readonly string _mirrorsFilePath = mirrorsFilePath ?? Path.Combine(AppContext.BaseDirectory, "update-mirrors.json");
    private readonly string _releasePublicKeyBase64 = releasePublicKeyBase64 ?? Metadata("ReleasePublicKey");
    private readonly object _checkSync = new();
    private Task<Release?>? _inFlightCheck;
    private Release? _available;

    public static string CurrentVersion { get; } = typeof(AppUpdates).Assembly
        .GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion.Split('+')[0];

    public static bool Installed => new[] { Registry.CurrentUser, Registry.LocalMachine }.Any(hive =>
    {
        using var key = hive.OpenSubKey($@"Software\Microsoft\Windows\CurrentVersion\Uninstall\{{{Metadata("InstallerId")}}}_is1");
        return key?.GetValue("InstallLocation") is string directory && string.Equals(
            Path.TrimEndingDirectorySeparator(directory), Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory),
            StringComparison.OrdinalIgnoreCase);
    });

    internal enum MirrorChannel { Official, Proxy, PrefixMirror }

    internal sealed record MirrorSource(string Id, string Name, MirrorChannel Channel, bool SupportsApi, string? PrefixUrl = null)
    {
        public string BuildUrl(string targetUrl) => Channel == MirrorChannel.PrefixMirror && !string.IsNullOrEmpty(PrefixUrl)
            ? PrefixUrl.TrimEnd('/') + "/" + targetUrl
            : targetUrl;
    }

    internal sealed record MirrorProbeResult(
        string Id,
        string Name,
        bool Verified,
        long LatencyMs,
        long SpeedBytesPerSec,
        string Message,
        bool Recommended);

    internal sealed record ReleaseCandidate(
        string Version,
        string FileName,
        string Url,
        long Size,
        string? ApiDigest,
        string ManifestUrl,
        string SignatureUrl,
        MirrorSource Source);

    internal sealed record Release(
        string Version,
        string FileName,
        string Url,
        long Size,
        string Digest,
        bool SignatureVerified,
        string? RecommendedMirrorId = null,
        IReadOnlyList<MirrorProbeResult>? Mirrors = null);

    internal sealed record DownloadResult(string Path, string MirrorId, string MirrorName);

    internal sealed record ApplyResult(string Mode, string Path);

    public static void CleanupStaleFiles(string? updatesDirectory = null, string? appDirectory = null)
    {
        var dir = appDirectory ?? AppContext.BaseDirectory;
        try
        {
            foreach (var old in Directory.EnumerateFiles(dir, "*.old.*", SearchOption.AllDirectories))
            {
                try { File.Delete(old); } catch { }
            }
        }
        catch { }

        if (!string.IsNullOrEmpty(updatesDirectory))
        {
            var staleUpdater = Path.Combine(updatesDirectory, "update.exe");
            if (File.Exists(staleUpdater)) try { File.Delete(staleUpdater); } catch { }
        }
    }

    private IReadOnlyList<MirrorSource> LoadConfiguredMirrors()
    {
        if (!File.Exists(_mirrorsFilePath))
            throw new UserError("缺少更新镜像配置文件 update-mirrors.json。");

        var parsed = JsonSerializer.Deserialize<MirrorSource[]>(File.ReadAllText(_mirrorsFilePath), MirrorJsonOptions);
        if (parsed is null || parsed.Length == 0)
            throw new UserError("更新镜像配置文件 update-mirrors.json 为空或格式无效。");

        return parsed;
    }

    private static HttpClient CreatePooledClient(bool useSystemProxy)
    {
        var handler = new SocketsHttpHandler
        {
            ConnectTimeout = TimeSpan.FromSeconds(5),
            PooledConnectionLifetime = TimeSpan.FromMinutes(2),
            MaxConnectionsPerServer = 16,
            AutomaticDecompression = DecompressionMethods.None,
            UseProxy = useSystemProxy
        };
        var http = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
        http.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", Program.AppName + "/" + CurrentVersion);
        return http;
    }

    private IReadOnlyList<MirrorSource> GetCandidateSources()
    {
        var configured = LoadConfiguredMirrors();
        var list = new List<MirrorSource>(configured.Count + 1);
        if (_getProxy?.Invoke() is { Enabled: true })
            list.Add(new("proxy", "SnowHalo 代理", MirrorChannel.Proxy, SupportsApi: true));
        list.AddRange(configured);
        return list;
    }

    private HttpClient SelectClient(MirrorSource source, HttpClient? proxyClient) =>
        _injectedClient ?? (source.Channel switch
        {
            MirrorChannel.Proxy => proxyClient ?? OfficialClient,
            MirrorChannel.PrefixMirror => DirectMirrorClient,
            _ => OfficialClient
        });

    private (HttpClient Client, bool DisposeAfterUse) AcquireClient(MirrorChannel channel, ProxyEndpointSettings? proxy)
    {
        if (_injectedClient is not null)
            return (_injectedClient, false);

        return channel switch
        {
            MirrorChannel.Proxy when proxy is { Enabled: true } =>
                (ProxyDiagnostics.CreateHttpClient(proxy, 15 * 60 * 1000, Program.AppName + "/" + CurrentVersion), true),
            MirrorChannel.PrefixMirror => (DirectMirrorClient, false),
            _ => (OfficialClient, false)
        };
    }

    public Task<Release?> CheckAsync()
    {
        lock (_checkSync)
        {
            if (_inFlightCheck is { IsCompleted: false } existing)
                return existing;

            var task = CheckCoreAsync();
            _inFlightCheck = task;
            return task;
        }
    }

    private async Task<Release?> CheckCoreAsync()
    {
        _available = null;
        var apiUrl = $"https://api.github.com/repos{Repository.AbsolutePath}releases/latest";
        var arch = RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant();
        var proxy = _getProxy?.Invoke();
        var apiSources = GetCandidateSources().Where(s => s.SupportsApi).ToArray();

        HttpClient? proxyClient = null;
        if (_injectedClient is null && proxy is { Enabled: true })
            proxyClient = ProxyDiagnostics.CreateHttpClient(proxy, MetadataTimeoutMs, Program.AppName + "/" + CurrentVersion);

        try
        {
            using var raceCts = new CancellationTokenSource(MetadataTimeoutMs);
            var pending = apiSources.Select(source =>
                TryFetchReleaseFromSourceAsync(SelectClient(source, proxyClient), source, apiUrl, arch, raceCts.Token)).ToList();

            bool sawNotFound = false;
            bool sawRateLimit = false;
            UserError? userError = null;
            Exception? lastError = null;
            ReleaseCandidate? found = null;

            while (pending.Count > 0)
            {
                var finished = await Task.WhenAny(pending);
                pending.Remove(finished);
                var outcome = await finished;

                if (outcome.Succeeded)
                {
                    raceCts.Cancel();
                    found = outcome.Candidate;
                    break;
                }

                sawNotFound |= outcome.NotFound;
                sawRateLimit |= outcome.RateLimited;
                if (outcome.Error is UserError ue) userError ??= ue;
                else if (outcome.Error is not null && !outcome.Cancelled) lastError = outcome.Error;
            }

            if (found is null)
            {
                if (userError is not null) throw userError;
                if (sawNotFound) throw new UserError("尚未发布可下载的正式版本。");
                if (sawRateLimit) throw new UserError("GitHub 与镜像暂时限制了更新请求，请稍后再试。");
                if (lastError is not null)
                    throw new UserError($"检查更新失败：{lastError.Message}");
                return null;
            }

            var verified = await VerifyManifestAsync(SelectClient(found.Source, proxyClient), found);
            var probed = await ProbeMirrorsAsync(verified);
            _available = probed;
            return probed;
        }
        finally
        {
            proxyClient?.Dispose();
        }
    }

    internal async Task<Release> VerifyManifestAsync(HttpClient http, ReleaseCandidate candidate)
    {
        using var cts = new CancellationTokenSource(MetadataTimeoutMs);
        var manifestTask = FetchBytesLimitedAsync(http, candidate.Source.BuildUrl(candidate.ManifestUrl), 1024 * 1024, cts.Token);
        var sigTask = FetchBytesLimitedAsync(http, candidate.Source.BuildUrl(candidate.SignatureUrl), 8192, cts.Token);
        await Task.WhenAll(manifestTask, sigTask);

        var manifestBytes = await manifestTask;
        var sigBytesRaw = await sigTask;

        byte[] signatureBytes;
        try
        {
            signatureBytes = Convert.FromBase64String(System.Text.Encoding.UTF8.GetString(sigBytesRaw).Trim());
        }
        catch (FormatException)
        {
            throw new UserError("更新签名文件格式无效，已拒绝此更新。");
        }

        var spkiBytes = Convert.FromBase64String(_releasePublicKeyBase64);
        var expectedFp = Convert.ToHexString(SHA256.HashData(spkiBytes)).ToLowerInvariant();
        using var ecdsa = ECDsa.Create();
        ecdsa.ImportSubjectPublicKeyInfo(spkiBytes, out _);
        if (!ecdsa.VerifyData(manifestBytes, signatureBytes, HashAlgorithmName.SHA256))
            throw new UserError("更新清单数字签名验证失败，已拒绝此更新。");

        try
        {
            using var doc = JsonDocument.Parse(manifestBytes);
            var root = doc.RootElement;
            var algorithm = root.GetProperty("algorithm").GetString();
            var version = root.GetProperty("version").GetString();
            var fingerprint = root.GetProperty("publicKeyFingerprint").GetString();

            if (!string.Equals(algorithm, ExpectedAlgorithm, StringComparison.Ordinal))
                throw new UserError("更新清单签名算法不受支持。");
            if (!string.Equals(version, candidate.Version, StringComparison.Ordinal))
                throw new UserError("更新清单版本号与发布不匹配。");
            if (!string.Equals(fingerprint, expectedFp, StringComparison.OrdinalIgnoreCase))
                throw new UserError("更新清单公钥指纹不匹配。");

            var assetEntry = root.GetProperty("assets").GetProperty(candidate.FileName);
            var manifestSize = assetEntry.GetProperty("size").GetInt64();
            var manifestSha256 = assetEntry.GetProperty("sha256").GetString();

            if (manifestSize <= 0 || manifestSize != candidate.Size)
                throw new UserError("更新清单记录的文件大小与发布不符。");
            if (manifestSha256 is null || manifestSha256.Length != SHA256.HashSizeInBytes * 2 || !manifestSha256.All(Uri.IsHexDigit))
                throw new UserError("更新清单缺少有效的 SHA-256 校验值。");
            if (candidate.ApiDigest is not null && !string.Equals(candidate.ApiDigest, manifestSha256, StringComparison.OrdinalIgnoreCase))
                throw new UserError("更新清单摘要与发布资产不一致，已拒绝此更新。");

            return new Release(
                candidate.Version,
                candidate.FileName,
                candidate.Url,
                manifestSize,
                manifestSha256.ToLowerInvariant(),
                SignatureVerified: true);
        }
        catch (Exception ex) when (ex is JsonException or KeyNotFoundException or InvalidOperationException)
        {
            throw new UserError("更新清单格式无效，已拒绝此更新。");
        }
    }

    private async Task<byte[]> FetchBytesLimitedAsync(HttpClient http, string url, int maxBytes, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        if (http.DefaultRequestHeaders.UserAgent.Count == 0)
            req.Headers.UserAgent.ParseAdd(Program.AppName + "/" + CurrentVersion);

        using var resp = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        resp.EnsureSuccessStatusCode();
        if (resp.Content.Headers.ContentLength is { } len && len > maxBytes)
            throw new UserError("校验文件体积超出限制。");

        await using var stream = await resp.Content.ReadAsStreamAsync(ct);
        using var ms = new MemoryStream();
        var buffer = new byte[8192];
        int read;
        while ((read = await stream.ReadAsync(buffer, ct)) > 0)
        {
            if (ms.Length + read > maxBytes)
                throw new UserError("校验文件体积超出限制。");
            ms.Write(buffer, 0, read);
        }
        return ms.ToArray();
    }

    public async Task<Release> ProbeMirrorsAsync()
    {
        var release = _available ?? throw new UserError("请先检查更新。");
        var probed = await ProbeMirrorsAsync(release);
        _available = probed;
        return probed;
    }

    internal async Task<Release> ProbeMirrorsAsync(Release release)
    {
        var sources = GetCandidateSources();
        var proxy = _getProxy?.Invoke();

        HttpClient? proxyClient = null;
        if (_injectedClient is null && proxy is { Enabled: true })
            proxyClient = ProxyDiagnostics.CreateHttpClient(proxy, ProbeTimeoutMs, Program.AppName + "/" + CurrentVersion);

        try
        {
            using var gate = new SemaphoreSlim(ProbeConcurrency);
            var tasks = sources.Select(async source =>
            {
                await gate.WaitAsync();
                try
                {
                    return await ProbeSingleMirrorAsync(SelectClient(source, proxyClient), source, release);
                }
                finally
                {
                    gate.Release();
                }
            });

            var results = await Task.WhenAll(tasks);
            var sorted = results
                .OrderByDescending(r => r.Verified)
                .ThenBy(r => EstimatedDownloadSeconds(r, release.Size))
                .ThenBy(r => r.LatencyMs)
                .ToArray();

            var bestId = sorted.FirstOrDefault(r => r.Verified)?.Id;
            var marked = sorted
                .Select(r => r with { Recommended = bestId is not null && r.Id == bestId })
                .ToArray();

            return release with { RecommendedMirrorId = bestId, Mirrors = marked };
        }
        finally
        {
            proxyClient?.Dispose();
        }
    }

    internal static double EstimatedDownloadSeconds(MirrorProbeResult r, long fileSize)
    {
        if (!r.Verified || r.SpeedBytesPerSec <= 0) return double.MaxValue;
        return (r.LatencyMs / 1000.0) + ((double)fileSize / r.SpeedBytesPerSec);
    }

    internal async Task<MirrorProbeResult> ProbeSingleMirrorAsync(HttpClient http, MirrorSource source, Release release)
    {
        var url = source.BuildUrl(release.Url);
        using var cts = new CancellationTokenSource(ProbeTimeoutMs);
        var connectSw = Stopwatch.StartNew();

        try
        {
            var probeEnd = Math.Min(ProbeSampleBytes - 1, Math.Max(0, release.Size - 1));
            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            if (http.DefaultRequestHeaders.UserAgent.Count == 0)
                req.Headers.UserAgent.ParseAdd(Program.AppName + "/" + CurrentVersion);
            req.Headers.Range = new RangeHeaderValue(0, probeEnd);

            using var resp = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            var latencyMs = Math.Max(1, connectSw.ElapsedMilliseconds);

            if (resp.StatusCode != HttpStatusCode.OK && resp.StatusCode != HttpStatusCode.PartialContent)
                return ProbeFail(source, latencyMs, $"HTTP {(int)resp.StatusCode}");

            var mediaType = resp.Content.Headers.ContentType?.MediaType ?? "";
            if (!IsBinaryContentType(mediaType))
                return ProbeFail(source, latencyMs, $"响应类型异常 ({mediaType})");

            long? reportedSize = resp.StatusCode == HttpStatusCode.PartialContent
                ? resp.Content.Headers.ContentRange?.Length
                : resp.Content.Headers.ContentLength;

            if (reportedSize != release.Size)
                return ProbeFail(source, latencyMs, "文件大小未通过校验");

            var expectedSample = (int)Math.Min(ProbeSampleBytes, release.Size);
            var sample = new byte[expectedSample];
            await using var stream = await resp.Content.ReadAsStreamAsync(cts.Token);

            var transferSw = Stopwatch.StartNew();
            int totalRead = 0;
            while (totalRead < expectedSample)
            {
                int n = await stream.ReadAsync(sample.AsMemory(totalRead, expectedSample - totalRead), cts.Token);
                if (n == 0) break;
                totalRead += n;
            }
            transferSw.Stop();

            if (totalRead < expectedSample)
                return ProbeFail(source, latencyMs, "响应提前中断");

            if (!HasExactFileSignature(release.FileName, sample.AsSpan(0, totalRead)))
                return ProbeFail(source, latencyMs, "文件签名校验失败");

            var transferSeconds = Math.Max(transferSw.Elapsed.TotalSeconds, 0.001);
            var speed = (long)(totalRead / transferSeconds);
            return new MirrorProbeResult(
                source.Id, source.Name, true, latencyMs, speed,
                $"{latencyMs} ms · {FormatSpeed(speed)}", false);
        }
        catch (OperationCanceledException)
        {
            return ProbeFail(source, connectSw.ElapsedMilliseconds, "测速超时");
        }
        catch (Exception ex)
        {
            return ProbeFail(source, connectSw.ElapsedMilliseconds, ShortError(ex));
        }
    }

    private static MirrorProbeResult ProbeFail(MirrorSource source, long latencyMs, string message) =>
        new(source.Id, source.Name, false, latencyMs, 0, message, false);

    private sealed record FetchOutcome(bool Succeeded, ReleaseCandidate? Candidate, bool NotFound, bool RateLimited, bool Cancelled, Exception? Error);

    private async Task<FetchOutcome> TryFetchReleaseFromSourceAsync(
        HttpClient http, MirrorSource source, string apiUrl, string architecture, CancellationToken ct)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, source.BuildUrl(apiUrl));
            if (http.DefaultRequestHeaders.UserAgent.Count == 0)
                request.Headers.UserAgent.ParseAdd(Program.AppName + "/" + CurrentVersion);
            request.Headers.Accept.ParseAdd("application/vnd.github+json");

            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            if (response.StatusCode == HttpStatusCode.NotFound)
                return new(false, null, source.Channel is MirrorChannel.Official or MirrorChannel.Proxy, false, false, null);
            if (response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests)
                return new(false, null, false, true, false, new UserError("请求过于频繁"));
            response.EnsureSuccessStatusCode();

            using var json = await response.Content.ReadFromJsonAsync<JsonDocument>(cancellationToken: ct)
                ?? throw new UserError("返回了空的版本信息。");
            var selected = SelectRelease(json.RootElement, CurrentVersion, Installed, architecture, source);
            return new(true, selected, false, false, false, null);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            return new(false, null, false, false, true, null);
        }
        catch (Exception ex) when (ex is JsonException or KeyNotFoundException or InvalidOperationException)
        {
            return new(false, null, false, false, false, new UserError("返回的版本信息无效，请稍后重试。"));
        }
        catch (Exception ex)
        {
            return new(false, null, false, false, false, ex);
        }
    }

    internal static ReleaseCandidate? SelectRelease(JsonElement release, string current, bool installed, string architecture, MirrorSource source)
    {
        var tag = release.GetProperty("tag_name").GetString() ?? "";
        var version = tag.StartsWith('v') ? tag[1..] : tag;
        if (!Version.TryParse(version, out var latest)) throw new UserError("发布版本号无效。");
        var local = Version.Parse(current.Split('-')[0]);
        if (latest < local || (latest == local && !current.Contains('-'))) return null;

        var assetsArray = release.GetProperty("assets").EnumerateArray().ToArray();
        var suffix = installed ? $"-{architecture}.exe" : $"-win-{architecture}.zip";
        var pkgMatches = assetsArray.Where(asset =>
        {
            var name = asset.GetProperty("name").GetString();
            return name is not null && name.StartsWith(Program.AppName + "-", StringComparison.Ordinal)
                && name.EndsWith(suffix, StringComparison.OrdinalIgnoreCase);
        }).ToArray();

        if (pkgMatches.Length == 0) throw new UserError($"新版尚未提供 {architecture} {(installed ? "安装包" : "便携包")}。");
        if (pkgMatches.Length != 1) throw new UserError("发布中存在多个匹配的更新包，无法确定下载文件。");

        var selected = pkgMatches[0];
        var fileName = selected.GetProperty("name").GetString()!;
        var url = selected.GetProperty("browser_download_url").GetString();
        var size = selected.GetProperty("size").GetInt64();
        var digest = selected.TryGetProperty("digest", out var dEl) ? dEl.GetString() : null;

        if (fileName.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || size <= 0
            || !TryResolveReleaseAssetUri(url, out var address))
            throw new UserError("发布包缺少有效的下载地址。");

        string? apiChecksum = null;
        if (digest is not null)
        {
            if (!digest.StartsWith("sha256:", StringComparison.Ordinal))
                throw new UserError("发布包的 SHA-256 校验值格式无效。");
            var hex = digest["sha256:".Length..];
            if (hex.Length != SHA256.HashSizeInBytes * 2 || !hex.All(Uri.IsHexDigit))
                throw new UserError("发布包的 SHA-256 校验值无效。");
            apiChecksum = hex.ToLowerInvariant();
        }

        var manifestName = $"{Program.AppName}-{version}-manifest.json";
        var sigName = $"{manifestName}.sig";
        var manifestAsset = assetsArray.FirstOrDefault(a => string.Equals(a.GetProperty("name").GetString(), manifestName, StringComparison.Ordinal));
        var sigAsset = assetsArray.FirstOrDefault(a => string.Equals(a.GetProperty("name").GetString(), sigName, StringComparison.Ordinal));
        if (manifestAsset.ValueKind != JsonValueKind.Object || sigAsset.ValueKind != JsonValueKind.Object)
            throw new UserError("发布缺少数字签名或校验清单文件，已拒绝此更新。");

        var manifestUrl = manifestAsset.GetProperty("browser_download_url").GetString();
        var manifestSize = manifestAsset.GetProperty("size").GetInt64();
        var sigUrl = sigAsset.GetProperty("browser_download_url").GetString();
        var sigSize = sigAsset.GetProperty("size").GetInt64();

        if (manifestSize is <= 0 or > 1024 * 1024 || sigSize is <= 0 or > 8192
            || !TryResolveReleaseAssetUri(manifestUrl, out var manifestUri)
            || !TryResolveReleaseAssetUri(sigUrl, out var sigUri))
            throw new UserError("发布校验文件地址或体积无效，已拒绝此更新。");

        return new ReleaseCandidate(
            version,
            fileName,
            address.AbsoluteUri,
            size,
            apiChecksum,
            manifestUri.AbsoluteUri,
            sigUri.AbsoluteUri,
            source);
    }

    private static bool TryResolveReleaseAssetUri(string? url, out Uri uri)
    {
        if (Uri.TryCreate(url, UriKind.Absolute, out var parsed)
            && new Uri(Repository, "releases/download/").IsBaseOf(parsed))
        {
            uri = parsed;
            return true;
        }
        uri = null!;
        return false;
    }

    public async Task<DownloadResult> DownloadAsync(string directory, IProgress<int> progress, string? mirrorId = null)
    {
        var release = _available ?? throw new UserError("请先检查更新。");
        if (!release.SignatureVerified)
            throw new UserError("更新尚未通过内置公钥验签，无法下载。");

        var targetId = string.IsNullOrWhiteSpace(mirrorId) ? release.RecommendedMirrorId : mirrorId;
        if (string.IsNullOrWhiteSpace(targetId))
            throw new UserError("当前没有通过验证的可用镜像，请重新测速后重试。");

        var source = GetCandidateSources().FirstOrDefault(s => s.Id == targetId)
            ?? throw new UserError("指定的更新镜像无效或当前不可用。");

        Directory.CreateDirectory(directory);
        var destination = Path.Combine(directory, release.FileName);
        if (await IsVerifiedLocalFileAsync(destination, release))
        {
            progress.Report(100);
            return new DownloadResult(destination, source.Id, source.Name);
        }

        var temporary = destination + ".download";

        var (http, disposeAfterUse) = AcquireClient(source.Channel, _getProxy?.Invoke());
        try
        {
            await DownloadFromSourceAsync(http, source, release, temporary, progress);
            File.Move(temporary, destination, overwrite: true);
            return new DownloadResult(destination, source.Id, source.Name);
        }
        finally
        {
            if (disposeAfterUse) http.Dispose();
            TryDelete(temporary);
        }
    }

    public async Task<ApplyResult> ApplyAsync(string updatesDirectory, string? targetDirectory = null, bool? installedOverride = null)
    {
        var release = _available ?? throw new UserError("请先检查并下载更新。");
        if (!release.SignatureVerified)
            throw new UserError("更新尚未通过内置公钥验签，拒绝安装。");

        var packagePath = Path.Combine(updatesDirectory, release.FileName);
        if (!await IsVerifiedLocalFileAsync(packagePath, release))
            throw new UserError("更新包未找到或校验未通过，请重新下载。");

        bool installed = installedOverride ?? Installed;
        if (installed)
        {
            Process.Start(new ProcessStartInfo(packagePath) { UseShellExecute = true })?.Dispose();
            return new ApplyResult("installer", packagePath);
        }

        var targetDir = Path.TrimEndingDirectorySeparator(Path.GetFullPath(targetDirectory ?? AppContext.BaseDirectory));
        var stageDir = Path.Combine(updatesDirectory, $"stage-{release.Version}");
        if (Directory.Exists(stageDir)) Directory.Delete(stageDir, recursive: true);
        Directory.CreateDirectory(stageDir);

        ExtractZipSafely(packagePath, stageDir);

        var exeName = $"{Program.AppName}.exe";
        if (!File.Exists(Path.Combine(stageDir, exeName)))
            throw new UserError("便携更新包缺少主程序文件，已中止更新。");

        var updaterExe = Path.Combine(updatesDirectory, "update.exe");
        ExtractEmbeddedUpdater(updaterExe);

        var psi = new ProcessStartInfo(updaterExe)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = updatesDirectory
        };
        psi.ArgumentList.Add("--pid");
        psi.ArgumentList.Add(Environment.ProcessId.ToString());
        psi.ArgumentList.Add("--stage");
        psi.ArgumentList.Add(stageDir);
        psi.ArgumentList.Add("--target");
        psi.ArgumentList.Add(targetDir);
        psi.ArgumentList.Add("--zip");
        psi.ArgumentList.Add(packagePath);

        Process.Start(psi)?.Dispose();
        return new ApplyResult("portable", packagePath);
    }

    private static void ExtractEmbeddedUpdater(string destinationPath)
    {
        using var stream = typeof(AppUpdates).Assembly.GetManifestResourceStream("SnowHalo.update.exe")
            ?? throw new UserError("缺少内置更新组件 update.exe。");
        using var file = new FileStream(destinationPath, FileMode.Create, FileAccess.Write, FileShare.None);
        stream.CopyTo(file);
    }

    private static async Task<bool> IsVerifiedLocalFileAsync(string path, Release release)
    {
        if (!File.Exists(path)) return false;
        var info = new FileInfo(path);
        if (info.Length != release.Size) return false;
        await using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, FileOptions.Asynchronous);
        var hash = await SHA256.HashDataAsync(stream);
        return Convert.ToHexString(hash).Equals(release.Digest, StringComparison.OrdinalIgnoreCase);
    }

    private static void ExtractZipSafely(string zipPath, string destinationDir)
    {
        var fullDest = Path.GetFullPath(destinationDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
            + Path.DirectorySeparatorChar;
        using var archive = ZipFile.OpenRead(zipPath);
        foreach (var entry in archive.Entries)
        {
            var entryPath = Path.GetFullPath(Path.Combine(fullDest, entry.FullName));
            if (!entryPath.StartsWith(fullDest, StringComparison.OrdinalIgnoreCase))
                throw new UserError("便携更新包包含非法路径，已拒绝解压。");

            if (string.IsNullOrEmpty(entry.Name))
            {
                Directory.CreateDirectory(entryPath);
                continue;
            }

            Directory.CreateDirectory(Path.GetDirectoryName(entryPath)!);
            entry.ExtractToFile(entryPath, overwrite: true);
        }
    }

    private static async Task DownloadFromSourceAsync(
        HttpClient http, MirrorSource source, Release release, string temporary, IProgress<int> progress)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(15));
        using var req = new HttpRequestMessage(HttpMethod.Get, source.BuildUrl(release.Url));
        if (http.DefaultRequestHeaders.UserAgent.Count == 0)
            req.Headers.UserAgent.ParseAdd(Program.AppName + "/" + CurrentVersion);

        using var response = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        response.EnsureSuccessStatusCode();

        var mediaType = response.Content.Headers.ContentType?.MediaType ?? "";
        if (!IsBinaryContentType(mediaType))
            throw new UserError($"镜像 {source.Name} 返回了无效的响应类型 ({mediaType})。");

        if (response.Content.Headers.ContentLength != release.Size)
            throw new UserError($"镜像 {source.Name} 返回的文件大小与已签名清单不符。");

        await using (var sourceStream = await response.Content.ReadAsStreamAsync(timeout.Token))
        await using (var file = new FileStream(temporary, new FileStreamOptions
        { Mode = FileMode.Create, Access = FileAccess.Write, Options = FileOptions.Asynchronous, Share = FileShare.None }))
        using (var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256))
        {
            var buffer = new byte[81920];
            long received = 0;
            var lastPercent = -1;
            bool signatureChecked = false;
            int count;
            while ((count = await sourceStream.ReadAsync(buffer, timeout.Token)) != 0)
            {
                if (!signatureChecked)
                {
                    signatureChecked = true;
                    if (!HasExactFileSignature(release.FileName, buffer.AsSpan(0, count)))
                        throw new UserError($"镜像 {source.Name} 返回的文件签名校验未通过。");
                }
                received += count;
                if (received > release.Size)
                    throw new UserError("更新包大小与已签名清单不符，请重新检查更新。");
                await file.WriteAsync(buffer.AsMemory(0, count), timeout.Token);
                hash.AppendData(buffer, 0, count);
                var percent = (int)(received * 100 / release.Size);
                if (percent != lastPercent) progress.Report(lastPercent = percent);
            }
            if (received != release.Size || !Convert.ToHexString(hash.GetHashAndReset()).Equals(release.Digest, StringComparison.OrdinalIgnoreCase))
                throw new UserError($"镜像 {source.Name} 下载的更新包 SHA-256 校验失败。");
        }
    }

    internal static bool IsBinaryContentType(string mediaType) =>
        string.IsNullOrEmpty(mediaType) ||
        (!mediaType.StartsWith("text/", StringComparison.OrdinalIgnoreCase) &&
         !mediaType.Contains("json", StringComparison.OrdinalIgnoreCase) &&
         !mediaType.Contains("xml", StringComparison.OrdinalIgnoreCase));

    internal static bool HasExactFileSignature(string fileName, ReadOnlySpan<byte> bytes)
    {
        if (fileName.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            return bytes.Length >= 2 && bytes[0] == 0x4D && bytes[1] == 0x5A;
        if (fileName.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
            return bytes.Length >= 4 && bytes[0] == 0x50 && bytes[1] == 0x4B && bytes[2] == 0x03 && bytes[3] == 0x04;
        return true;
    }

    private static string FormatSpeed(long bytesPerSec)
    {
        if (bytesPerSec >= 1024 * 1024)
            return $"{bytesPerSec / (1024.0 * 1024.0):F1} MB/s";
        if (bytesPerSec >= 1024)
            return $"{bytesPerSec / 1024.0:F0} KB/s";
        return $"{bytesPerSec} B/s";
    }

    private static string ShortError(Exception ex)
    {
        if (ex is HttpRequestException hre && hre.StatusCode is { } code)
            return $"HTTP {(int)code}";
        var msg = ex.InnerException?.Message ?? ex.Message;
        return msg.Length > 48 ? msg[..45] + "..." : msg;
    }

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { }
    }
}
