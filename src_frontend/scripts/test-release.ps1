[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    & node --run test
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
