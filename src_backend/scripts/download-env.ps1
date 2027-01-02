[CmdletBinding()]
param(
    [ValidateSet('x64-windows', 'x64-windows-static', 'arm64-windows', 'arm64-windows-static')]
    [string]$Triplet = $(if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64-windows' } else { 'x64-windows' })
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'windows-build-tools.ps1')
Initialize-WindowsBuildTools -Architecture ($Triplet.Split('-')[0])

$dependencies = Join-Path (Split-Path -Parent $PSScriptRoot) 'build\dependencies'
$buildTrees = Join-Path $dependencies 'buildtrees'
$mapping = $null
try {
    # The boost-system port requires a build tree path of at most 37 characters.
    # Only shorten temporary build paths. Installed packages keep their permanent paths.
    if ((Join-Path $buildTrees 'boost-system').Length -gt 37 -and $dependencies -match '^[A-Za-z]:\\') {
        [void][IO.Directory]::CreateDirectory($dependencies)
        $inUse = [IO.DriveInfo]::GetDrives().Name
        foreach ($letter in 90..68) {
            $drive = [char]$letter + ':'
            if ($inUse -contains "$drive\") { continue }
            & subst.exe $drive $dependencies
            if ($LASTEXITCODE -eq 0) {
                $mapping = $drive
                $buildTrees = "$drive/buildtrees"
                break
            }
        }
    }
    & cmake "-DTRIPLET=$Triplet" "-DBUILDTREES_ROOT=$buildTrees" -P (Join-Path $PSScriptRoot 'download-env.cmake')
    $result = $LASTEXITCODE
}
finally {
    if ($mapping) { & subst.exe $mapping /D }
}
exit $result
