$ErrorActionPreference = 'Stop'
$started = Get-Date
Push-Location $PSScriptRoot
try {
    & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'build.ps1')
    if ($LASTEXITCODE -ne 0) { throw "build.ps1 failed with exit code $LASTEXITCODE" }

    $portableRoot = Join-Path $PSScriptRoot 'Cliepp-Portable'
    $zipPath = Join-Path $PSScriptRoot 'Cliepp-Portable-win64.zip'

    if (Test-Path $portableRoot) { Remove-Item -Recurse -Force $portableRoot }
    if (Test-Path $zipPath) { Remove-Item -Force $zipPath }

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

    & tar.exe -a -c -f $zipPath -C $PSScriptRoot 'Cliepp-Portable'
    if ($LASTEXITCODE -ne 0) {
        Compress-Archive -Path $portableRoot -DestinationPath $zipPath -CompressionLevel Optimal -Force
    }

    $dirMiB = ((Get-ChildItem $portableRoot -Recurse -File | Measure-Object Length -Sum).Sum) / 1MB
    $zipMiB = (Get-Item $zipPath).Length / 1MB
    Write-Output ("Portable folder : {0} ({1:N2} MiB)" -f $portableRoot, $dirMiB)
    Write-Output ("Portable archive: {0} ({1:N2} MiB)" -f $zipPath, $zipMiB)
    Write-Output ("Done in {0:N1}s" -f ((Get-Date) - $started).TotalSeconds)
} finally {
    Pop-Location
}
