$ErrorActionPreference = 'Stop'
$started = Get-Date
Push-Location $PSScriptRoot
try {
    $modelInfo = & .\.venv\Scripts\python.exe -c "import json; from clipx.face import MODEL_URL, MODEL_PATH; print(json.dumps({'url': MODEL_URL, 'name': MODEL_PATH.name}))"
    if ($LASTEXITCODE -ne 0) { throw 'Could not read face model configuration' }
    $model = $modelInfo | ConvertFrom-Json
    $cache = Join-Path $PSScriptRoot 'build\models'
    New-Item -ItemType Directory -Path $cache -Force | Out-Null
    $target = Join-Path $cache $model.name
    if (-not (Test-Path $target -PathType Leaf)) {
        $partial = "$target.part"
        try {
            Invoke-WebRequest -Uri $model.url -OutFile $partial -UseBasicParsing -TimeoutSec 120
            if ((Get-Item $partial).Length -eq 0) { throw 'Face model download was empty' }
            Move-Item $partial $target -Force
        } finally {
            if (Test-Path $partial) { Remove-Item $partial -Force }
        }
    }
    Write-Output ("Face model: {0} ({1} bytes)" -f $target, (Get-Item $target).Length)

    $ffmpegBin = Join-Path $PSScriptRoot 'build\ffmpeg-shared\bin'
    New-Item -ItemType Directory -Path $ffmpegBin -Force | Out-Null
    $hasSharedFfmpeg = (Test-Path (Join-Path $ffmpegBin 'ffmpeg.exe') -PathType Leaf) -and
        (Test-Path (Join-Path $ffmpegBin 'ffprobe.exe') -PathType Leaf) -and
        (@(Get-ChildItem $ffmpegBin -Filter '*.dll' -ErrorAction SilentlyContinue).Count -gt 0)
    if (-not $hasSharedFfmpeg) {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest' -Headers @{ 'User-Agent' = 'Cliepp' } -TimeoutSec 30
        $asset = $rel.assets | Where-Object { $_.name -match '^ffmpeg-N-.*-win64-gpl-shared\.zip$' } | Select-Object -First 1
        if (-not $asset) {
            $asset = $rel.assets | Where-Object { $_.name -match 'win64-gpl-shared\.zip$' } | Select-Object -First 1
        }
        if (-not $asset) { throw 'Could not locate BtbN win64-gpl-shared.zip release asset' }
        $ffZip = Join-Path $PSScriptRoot 'build\ffmpeg-shared.zip'
        $ffPart = "$ffZip.part"
        try {
            Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $ffPart -Headers @{ 'User-Agent' = 'Cliepp' } -UseBasicParsing -TimeoutSec 300
            if ((Get-Item $ffPart).Length -eq 0) { throw 'FFmpeg shared download was empty' }
            Move-Item $ffPart $ffZip -Force
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            $archive = [System.IO.Compression.ZipFile]::OpenRead($ffZip)
            try {
                foreach ($entry in $archive.Entries) {
                    $norm = $entry.FullName -replace '\\', '/'
                    if ($norm -match '/bin/(ffmpeg\.exe|ffprobe\.exe|[^/]+\.dll)$') {
                        $outFile = Join-Path $ffmpegBin ([IO.Path]::GetFileName($norm))
                        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $outFile, $true)
                    }
                }
            } finally {
                $archive.Dispose()
            }
        } finally {
            if (Test-Path $ffPart) { Remove-Item $ffPart -Force -ErrorAction SilentlyContinue }
            if (Test-Path $ffZip) { Remove-Item $ffZip -Force -ErrorAction SilentlyContinue }
        }
        & (Join-Path $ffmpegBin 'ffmpeg.exe') -version | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Shared ffmpeg.exe verification failed' }
        & (Join-Path $ffmpegBin 'ffprobe.exe') -version | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Shared ffprobe.exe verification failed' }
    }
    $ffMiB = ((Get-ChildItem $ffmpegBin -File | Measure-Object Length -Sum).Sum) / 1MB
    Write-Output ("FFmpeg shared: {0} ({1:N2} MiB)" -f $ffmpegBin, $ffMiB)

    $ErrorActionPreference = 'Continue' # Windows PowerShell treats redirected native stderr as errors.
    & .\.venv\Scripts\python.exe -m PyInstaller --noconfirm clipx.spec
    $ErrorActionPreference = 'Stop'
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed with exit code $LASTEXITCODE" }
    Copy-Item -Path (Join-Path $PSScriptRoot 'Cliepp.exe.config') -Destination (Join-Path $PSScriptRoot 'dist\Cliepp\Cliepp.exe.config') -Force
    $bytes = (Get-ChildItem .\dist\Cliepp -Recurse -File | Measure-Object Length -Sum).Sum
    Write-Output ("Build: {0:N2} MiB, {1:N1} seconds, {2}\dist\Cliepp" -f ($bytes / 1MB), ((Get-Date) - $started).TotalSeconds, $PSScriptRoot)
} finally {
    Pop-Location
}
