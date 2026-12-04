$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    & node --run test:live -- @args
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
