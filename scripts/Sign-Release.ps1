param(
    [string]$Version,
    [string[]]$Files,
    [string]$OutDir,
    [string]$Secret = $env:RELEASE_SIGNING_SECRET,
    [switch]$PrintPublicKey
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($Secret)) {
    throw 'Signing secret is required via -Secret or RELEASE_SIGNING_SECRET.'
}

$salt = [Text.Encoding]::UTF8.GetBytes('SnowHalo-Release-Signing-ECDSA-P256-v1')
$passBytes = [Text.Encoding]::UTF8.GetBytes($Secret)
$okm = [Security.Cryptography.Rfc2898DeriveBytes]::Pbkdf2(
    $passBytes,
    $salt,
    210000,
    [Security.Cryptography.HashAlgorithmName]::SHA256,
    48
)

$curveOrder = [Numerics.BigInteger]::Parse(
    '00ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551',
    [Globalization.NumberStyles]::HexNumber
)
$rawScalar = [Numerics.BigInteger]::new($okm, $true, $true)
$dInt = ($rawScalar % ($curveOrder - 1)) + 1
$dBytesRaw = $dInt.ToByteArray($true, $true)
$dBytes = [byte[]]::new(32)
[Array]::Copy($dBytesRaw, 0, $dBytes, 32 - $dBytesRaw.Length, $dBytesRaw.Length)

$ecParams = [Security.Cryptography.ECParameters]::new()
$ecParams.Curve = [Security.Cryptography.ECCurve+NamedCurves]::nistP256
$ecParams.D = $dBytes

$ecdsa = [Security.Cryptography.ECDsa]::Create($ecParams)
try {
    $pubSpki = $ecdsa.ExportSubjectPublicKeyInfo()
    $pubB64 = [Convert]::ToBase64String($pubSpki)
    $pubFp = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($pubSpki)).ToLowerInvariant()

    if ($PrintPublicKey) {
        Write-Output "SPKI_BASE64=$pubB64"
        Write-Output "FINGERPRINT=$pubFp"
        return
    }

    if ([string]::IsNullOrWhiteSpace($Version)) { throw '-Version is required.' }
    if (!$Files -or $Files.Count -eq 0) { throw '-Files is required.' }
    if ([string]::IsNullOrWhiteSpace($OutDir)) { throw '-OutDir is required.' }

    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    $utf8NoBom = [Text.UTF8Encoding]::new($false)

    $assets = [ordered]@{}
    $sumLines = [Collections.Generic.List[string]]::new()

    foreach ($filePath in $Files) {
        if (!(Test-Path -LiteralPath $filePath -PathType Leaf)) {
            throw "Release artifact not found: $filePath"
        }
        $item = Get-Item -LiteralPath $filePath
        $stream = [IO.File]::OpenRead($item.FullName)
        try {
            $sha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)).ToLowerInvariant()
        } finally {
            $stream.Dispose()
        }
        $assets[$item.Name] = [ordered]@{
            size = $item.Length
            sha256 = $sha
        }
        $sumLines.Add("$sha *$($item.Name)")
    }

    $manifestObj = [ordered]@{
        version = $Version
        tag = "v$Version"
        algorithm = 'ECDSA-P256-SHA256'
        publicKeyFingerprint = $pubFp
        assets = $assets
    }
    $manifestJson = ($manifestObj | ConvertTo-Json -Depth 5).Replace("`r`n", "`n") + "`n"
    $manifestBytes = $utf8NoBom.GetBytes($manifestJson)
    $manifestSig = [Convert]::ToBase64String($ecdsa.SignData($manifestBytes, [Security.Cryptography.HashAlgorithmName]::SHA256))

    $sumsText = ($sumLines -join "`n") + "`n"
    $sumsBytes = $utf8NoBom.GetBytes($sumsText)
    $sumsSig = [Convert]::ToBase64String($ecdsa.SignData($sumsBytes, [Security.Cryptography.HashAlgorithmName]::SHA256))

    $manifestPath = Join-Path $OutDir "SnowHalo-$Version-manifest.json"
    $manifestSigPath = "$manifestPath.sig"
    $sumsPath = Join-Path $OutDir "SnowHalo-$Version-SHA256SUMS.txt"
    $sumsSigPath = "$sumsPath.sig"
    $pubPemPath = Join-Path $OutDir 'SnowHalo-release-public.pem'

    [IO.File]::WriteAllBytes($manifestPath, $manifestBytes)
    [IO.File]::WriteAllText($manifestSigPath, "$manifestSig`n", $utf8NoBom)
    [IO.File]::WriteAllBytes($sumsPath, $sumsBytes)
    [IO.File]::WriteAllText($sumsSigPath, "$sumsSig`n", $utf8NoBom)

    $pemLines = [Collections.Generic.List[string]]::new()
    $pemLines.Add('-----BEGIN PUBLIC KEY-----')
    for ($i = 0; $i -lt $pubB64.Length; $i += 64) {
        $pemLines.Add($pubB64.Substring($i, [Math]::Min(64, $pubB64.Length - $i)))
    }
    $pemLines.Add('-----END PUBLIC KEY-----')
    [IO.File]::WriteAllText($pubPemPath, ($pemLines -join "`n") + "`n", $utf8NoBom)

    # Self-verify using public key only
    $verifier = [Security.Cryptography.ECDsa]::Create()
    try {
        $verifier.ImportSubjectPublicKeyInfo($pubSpki, [ref]$null)
        if (!$verifier.VerifyData([IO.File]::ReadAllBytes($manifestPath), [Convert]::FromBase64String(([IO.File]::ReadAllText($manifestSigPath)).Trim()), [Security.Cryptography.HashAlgorithmName]::SHA256)) {
            throw 'Self-verification failed for manifest signature.'
        }
        if (!$verifier.VerifyData([IO.File]::ReadAllBytes($sumsPath), [Convert]::FromBase64String(([IO.File]::ReadAllText($sumsSigPath)).Trim()), [Security.Cryptography.HashAlgorithmName]::SHA256)) {
            throw 'Self-verification failed for SHA256SUMS signature.'
        }
    } finally {
        $verifier.Dispose()
    }

    Write-Host "Signed release v$Version with public key $pubFp"
} finally {
    $ecdsa.Dispose()
}
