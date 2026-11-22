[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$manager = Join-Path (Split-Path -Parent $projectRoot) 'scripts/local-service.ps1'
& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $manager 'stop' $projectRoot
exit $LASTEXITCODE
