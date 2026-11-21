[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot

$environmentFile = Join-Path $projectRoot 'build/dependencies/environment.json'
if (-not (Test-Path -LiteralPath $environmentFile)) {
    throw 'Dependencies are not installed. Run src_backend/scripts/download-env.ps1 first.'
}
$dependencyEnvironment = Get-Content -Raw -LiteralPath $environmentFile | ConvertFrom-Json
. (Join-Path $PSScriptRoot 'windows-build-tools.ps1')
Initialize-WindowsBuildTools -Architecture ($dependencyEnvironment.triplet.Split('-')[0])

Push-Location $projectRoot
try {
    & cmake --preset release
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    & cmake --build --preset release --parallel
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
finally {
    Pop-Location
}
