# Pass a CTest preset as the first argument, for example release-full to run the full suite.
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateNotNullOrEmpty()]
    [string]$Preset = 'release'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot

Push-Location $projectRoot
try {
    if (-not (Test-Path -LiteralPath 'build/release/cmake/CMakeCache.txt')) {
        throw 'Release build not found. Run src_backend/scripts/build-release.ps1 first.'
    }

    $ctest = Get-Command ctest -CommandType Application -ErrorAction SilentlyContinue
    $ctestPath = if ($ctest) { $ctest.Source } else { $null }
    if (-not $ctestPath) {
        # Also support CTest bundled with Visual Studio, without requiring Ninja.
        $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
        if (Test-Path -LiteralPath $vswhere) {
            $vsPath = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.CMake.Project -property installationPath
            if ($vsPath) {
                $ctestPath = Join-Path $vsPath 'Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/ctest.exe'
            }
        }
    }
    if (-not $ctestPath -or -not (Test-Path -LiteralPath $ctestPath)) {
        throw 'CTest 3.21+ is required. Install CMake on PATH or install Visual Studio C++ CMake tools.'
    }

    & $ctestPath --preset $Preset
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
finally {
    Pop-Location
}
