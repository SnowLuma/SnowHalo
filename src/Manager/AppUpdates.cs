using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Win32;

namespace SnowHalo;

internal sealed class AppUpdates(HttpClient? client = null)
{
    private static string Metadata(string key) => typeof(AppUpdates).Assembly
        .GetCustomAttributes<AssemblyMetadataAttribute>().Single(attribute => attribute.Key == key).Value!;
    private static readonly Uri Repository = new(Metadata("RepositoryUrl").TrimEnd('/') + "/");
    private static readonly HttpClient SharedClient = new();
    private readonly HttpClient _client = client ?? SharedClient;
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

    internal sealed record Release(string Version, string FileName, string Url, long Size, string Digest);

    public async Task<Release?> CheckAsync()
    {
        _available = null;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        using var request = new HttpRequestMessage(HttpMethod.Get, $"https://api.github.com/repos{Repository.AbsolutePath}releases/latest");
        request.Headers.UserAgent.ParseAdd(Program.AppName + "/" + CurrentVersion);
        request.Headers.Accept.ParseAdd("application/vnd.github+json");
        using var response = await _client.SendAsync(request, timeout.Token);
        if (response.StatusCode == HttpStatusCode.NotFound) throw new UserError("尚未发布可下载的正式版本。");
        if (response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests)
            throw new UserError("GitHub 暂时限制了更新请求，请稍后再试。");
        response.EnsureSuccessStatusCode();

        try
        {
            using var json = await response.Content.ReadFromJsonAsync<JsonDocument>(cancellationToken: timeout.Token)
                ?? throw new UserError("GitHub 返回了空的版本信息。");
            _available = SelectRelease(json.RootElement, CurrentVersion, Installed, RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant());
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException)
        {
            throw new UserError("GitHub 返回的版本信息无效，请稍后重试。");
        }
        return _available;
    }

    internal static Release? SelectRelease(JsonElement release, string current, bool installed, string architecture)
    {
        var tag = release.GetProperty("tag_name").GetString() ?? "";
        var version = tag.StartsWith('v') ? tag[1..] : tag;
        if (!Version.TryParse(version, out var latest)) throw new UserError("发布版本号无效。");
        var local = Version.Parse(current.Split('-')[0]);
        if (latest < local || (latest == local && !current.Contains('-'))) return null;

        var suffix = installed ? $"-{architecture}.exe" : $"-win-{architecture}.zip";
        var assets = release.GetProperty("assets").EnumerateArray().Where(asset =>
        {
            var name = asset.GetProperty("name").GetString();
            return name is not null && name.StartsWith(Program.AppName + "-", StringComparison.Ordinal)
                && name.EndsWith(suffix, StringComparison.OrdinalIgnoreCase);
        }).ToArray();

        if (assets.Length == 0) throw new UserError($"新版尚未提供 {architecture} {(installed ? "安装包" : "便携包")}。");
        if (assets.Length != 1) throw new UserError("发布中存在多个匹配的更新包，无法确定下载文件。");

        var selected = assets[0];
        var fileName = selected.GetProperty("name").GetString()!;
        var url = selected.GetProperty("browser_download_url").GetString();
        var size = selected.GetProperty("size").GetInt64();
        var digest = selected.GetProperty("digest").GetString();

        if (fileName.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || size <= 0
            || !Uri.TryCreate(url, UriKind.Absolute, out var address) || !new Uri(Repository, "releases/download/").IsBaseOf(address)
            || digest is null || !digest.StartsWith("sha256:", StringComparison.Ordinal))
            throw new UserError("发布包缺少有效的下载地址或 SHA-256 校验值。");

        var checksum = digest["sha256:".Length..];
        if (checksum.Length != SHA256.HashSizeInBytes * 2 || !checksum.All(Uri.IsHexDigit))
            throw new UserError("发布包的 SHA-256 校验值无效。");

        return new(version, fileName, address.AbsoluteUri, size, checksum);
    }

    public async Task<string> DownloadAsync(string directory, IProgress<int> progress)
    {
        var release = _available ?? throw new UserError("请先检查更新。");
        Directory.CreateDirectory(directory);
        var destination = Path.Combine(directory, release.FileName);
        var temporary = destination + ".download";
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(15));
        try
        {
            using var response = await _client.GetAsync(release.Url, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            response.EnsureSuccessStatusCode();
            await using (var source = await response.Content.ReadAsStreamAsync(timeout.Token))
            await using (var file = new FileStream(temporary, new FileStreamOptions
            { Mode = FileMode.Create, Access = FileAccess.Write, Options = FileOptions.Asynchronous, Share = FileShare.None }))
            using (var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256))
            {
                var buffer = new byte[81920];
                long received = 0;
                var lastPercent = -1;
                int count;
                while ((count = await source.ReadAsync(buffer, timeout.Token)) != 0)
                {
                    received += count;
                    if (received > release.Size) throw new UserError("更新包大小与发布信息不符，请重新检查更新。");
                    await file.WriteAsync(buffer.AsMemory(0, count), timeout.Token);
                    hash.AppendData(buffer, 0, count);
                    var percent = (int)(received * 100 / release.Size);
                    if (percent != lastPercent) progress.Report(lastPercent = percent);
                }
                if (received != release.Size || !Convert.ToHexString(hash.GetHashAndReset()).Equals(release.Digest, StringComparison.OrdinalIgnoreCase))
                    throw new UserError("更新包校验失败，请重新下载。");
            }
            File.Move(temporary, destination, overwrite: true);
            return destination;
        }
        finally { File.Delete(temporary); }
    }
}
