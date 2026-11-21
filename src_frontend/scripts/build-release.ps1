[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    & node --run build
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
