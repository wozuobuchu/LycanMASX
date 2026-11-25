[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    & node --run test:live
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
