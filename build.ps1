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
