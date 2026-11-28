$ErrorActionPreference = 'Stop'
$started = Get-Date
Push-Location $PSScriptRoot
try {
    & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'build.ps1')
    if ($LASTEXITCODE -ne 0) { throw "build.ps1 failed with exit code $LASTEXITCODE" }

    $portableRoot = Join-Path $PSScriptRoot 'Cliepp-Portable'
    $zipPath = Join-Path $PSScriptRoot 'Cliepp-Portable-win64.zip'
    $updateStage = Join-Path $PSScriptRoot 'Cliepp-Update'
    $updateZip = Join-Path $PSScriptRoot 'Cliepp-Update-win64.zip'
    $manifestPath = Join-Path $PSScriptRoot 'update-manifest.json'

    if (Test-Path $portableRoot) { Remove-Item -Recurse -Force $portableRoot }
    if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
    if (Test-Path $updateStage) { Remove-Item -Recurse -Force $updateStage }
    if (Test-Path $updateZip) { Remove-Item -Force $updateZip }

    New-Item -ItemType Directory -Path $portableRoot -Force | Out-Null
    Copy-Item -Path (Join-Path $PSScriptRoot 'dist\Cliepp\*') -Destination $portableRoot -Recurse -Force

    # Marker file enables portable mode (stores projects, renders, .env, and HF cache in .\data)
    Set-Content -Path (Join-Path $portableRoot 'portable.txt') -Value 'Cliepp Portable Mode - data stored in .\data' -Encoding UTF8
    $dataDir = Join-Path $portableRoot 'data'
    New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
    Copy-Item -Path (Join-Path $PSScriptRoot '.env.example') -Destination (Join-Path $dataDir '.env.example') -Force

    @(
        'Cliepp Portable (Windows x64)'
        '============================='
        ''
        '1. Ekstrak seluruh folder ini ke lokasi mana pun.'
        '2. Jalankan Cliepp.exe.'
        '3. Selama file portable.txt ada di sebelah Cliepp.exe, semua project,'
        '   hasil export, konfigurasi .env, dan cache model tersimpan di folder .\data.'
    ) | Set-Content -Path (Join-Path $portableRoot 'README-PORTABLE.txt') -Encoding UTF8

    # Deterministic runtime hash of frozen dependencies (excluding clipx/, models/, and base_library.zip)
    $internalDir = Join-Path $portableRoot '_internal'
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    try {
        $runtimeFiles = Get-ChildItem -Path $internalDir -Recurse -File | ForEach-Object {
            $rel = $_.FullName.Substring($internalDir.Length + 1).Replace('\', '/')
            if ($rel -notmatch '^(clipx|models)/' -and $rel -ne 'base_library.zip') {
                [pscustomobject]@{ Rel = $rel; Len = $_.Length; Full = $_.FullName }
            }
        } | Sort-Object Rel
        foreach ($rf in $runtimeFiles) {
            $fh = (Get-FileHash -Path $rf.Full -Algorithm SHA256).Hash.ToLowerInvariant()
            $line = $utf8NoBom.GetBytes("$($rf.Rel)|$($rf.Len)|$fh`n")
            [void]$sha.TransformBlock($line, 0, $line.Length, $line, 0)
        }
        [void]$sha.TransformFinalBlock([byte[]]@(), 0, 0)
        $runtimeHash = ([BitConverter]::ToString($sha.Hash) -replace '-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
    [System.IO.File]::WriteAllText((Join-Path $portableRoot 'runtime-hash.txt'), $runtimeHash, $utf8NoBom)

    & tar.exe -a -c -f $zipPath -C $PSScriptRoot 'Cliepp-Portable'
    if ($LASTEXITCODE -ne 0) {
        Compress-Archive -Path $portableRoot -DestinationPath $zipPath -CompressionLevel Optimal -Force
    }

    # App-only incremental patch zip (used when client runtime-hash.txt matches release update-manifest.json)
    $patchRoot = Join-Path $updateStage 'Cliepp-Portable'
    $patchInternal = Join-Path $patchRoot '_internal'
    New-Item -ItemType Directory -Path $patchInternal -Force | Out-Null
    Copy-Item -Path (Join-Path $portableRoot 'Cliepp.exe') -Destination $patchRoot -Force
    Copy-Item -Path (Join-Path $portableRoot 'Cliepp.exe.config') -Destination $patchRoot -Force
    Copy-Item -Path (Join-Path $portableRoot 'runtime-hash.txt') -Destination $patchRoot -Force
    Copy-Item -Path (Join-Path $internalDir 'clipx') -Destination (Join-Path $patchInternal 'clipx') -Recurse -Force
    if (Test-Path (Join-Path $internalDir 'models')) {
        Copy-Item -Path (Join-Path $internalDir 'models') -Destination (Join-Path $patchInternal 'models') -Recurse -Force
    }
    if (Test-Path (Join-Path $internalDir 'base_library.zip')) {
        Copy-Item -Path (Join-Path $internalDir 'base_library.zip') -Destination (Join-Path $patchInternal 'base_library.zip') -Force
    }

    & tar.exe -a -c -f $updateZip -C $updateStage 'Cliepp-Portable'
    if ($LASTEXITCODE -ne 0) {
        Compress-Archive -Path $patchRoot -DestinationPath $updateZip -CompressionLevel Optimal -Force
    }
    if (Test-Path $updateStage) { Remove-Item -Recurse -Force $updateStage }

    $versionMatch = [regex]::Match((Get-Content (Join-Path $PSScriptRoot 'clipx\__init__.py') -Raw), '__version__\s*=\s*["'']([^"'']+)["'']')
    $appVersion = if ($versionMatch.Success) { $versionMatch.Groups[1].Value } else { '' }
    $manifestJson = [ordered]@{
        version = $appVersion
        runtime_hash = $runtimeHash
        full_asset = 'Cliepp-Portable-win64.zip'
        full_size = (Get-Item $zipPath).Length
        update_asset = 'Cliepp-Update-win64.zip'
        update_size = (Get-Item $updateZip).Length
    } | ConvertTo-Json -Depth 3
    [System.IO.File]::WriteAllText($manifestPath, $manifestJson, $utf8NoBom)

    $dirMiB = ((Get-ChildItem $portableRoot -Recurse -File | Measure-Object Length -Sum).Sum) / 1MB
    $zipMiB = (Get-Item $zipPath).Length / 1MB
    $patchMiB = (Get-Item $updateZip).Length / 1MB
    Write-Output ("Portable folder : {0} ({1:N2} MiB)" -f $portableRoot, $dirMiB)
    Write-Output ("Portable full   : {0} ({1:N2} MiB)" -f $zipPath, $zipMiB)
    Write-Output ("App-only patch  : {0} ({1:N2} MiB)" -f $updateZip, $patchMiB)
    Write-Output ("Runtime hash    : {0}" -f $runtimeHash)
    Write-Output ("Done in {0:N1}s" -f ((Get-Date) - $started).TotalSeconds)
} finally {
    Pop-Location
}
