[CmdletBinding()]
param(
    [ValidateSet('x64-windows', 'x64-windows-static', 'arm64-windows', 'arm64-windows-static')]
    [string]$Triplet = $(if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64-windows' } else { 'x64-windows' })
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'windows-build-tools.ps1')
Initialize-WindowsBuildTools -Architecture ($Triplet.Split('-')[0])

# The shared installer refreshes upstream ports and installs only the manifest's selected dependencies.
& cmake "-DTRIPLET=$Triplet" -P (Join-Path $PSScriptRoot 'download-env.cmake')
exit $LASTEXITCODE
