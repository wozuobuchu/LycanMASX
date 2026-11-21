[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    & pnpm install --frozen-lockfile --prod=false --ignore-scripts
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
