[CmdletBinding()]
param(
    [Parameter(Position = 0)][string]$ProfileDirectory = 'Default',
    [string]$Origin = 'http://127.0.0.1:5173',
    [string]$UserDataDir
)

$ErrorActionPreference = 'Stop'
$arguments = @('--profile-directory', $ProfileDirectory, '--origin', $Origin)
if ($UserDataDir) { $arguments += @('--user-data-dir', $UserDataDir) }
& node (Join-Path $PSScriptRoot 'clear-recordings.mjs') @arguments
exit $LASTEXITCODE
