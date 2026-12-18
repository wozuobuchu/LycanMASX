[CmdletBinding()]
param([switch]$Locked)

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    if ($Locked) { & node scripts/install-dependencies.mjs --locked }
    else { & node scripts/install-dependencies.mjs }
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
