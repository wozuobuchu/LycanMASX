function Initialize-WindowsBuildTools {
    param([ValidateSet('x64', 'arm64')][string]$Architecture = 'x64')

    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
    if (-not (Test-Path -LiteralPath $vswhere)) {
        throw 'Install Visual Studio or Build Tools with Desktop development with C++ and CMake tools.'
    }
    $vsPath = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if ($LASTEXITCODE -ne 0 -or -not $vsPath) {
        throw 'Visual Studio C++ tools were not found. This project uses MSVC and matching vcpkg Windows triplets.'
    }

    $hostArchitecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'amd64' }
    $targetArchitecture = if ($Architecture -eq 'x64') { 'amd64' } else { 'arm64' }
    & (Join-Path $vsPath 'Common7/Tools/Launch-VsDevShell.ps1') -Arch $targetArchitecture -HostArch $hostArchitecture -SkipAutomaticLocation
    if (-not (Get-Command cl -CommandType Application -ErrorAction SilentlyContinue)) {
        throw 'MSVC environment initialization failed.'
    }
    $env:CC = 'cl'
    $env:CXX = 'cl'

    if (-not (Get-Command cmake -CommandType Application -ErrorAction SilentlyContinue) -or
        -not (Get-Command ninja -CommandType Application -ErrorAction SilentlyContinue)) {
        $cmakeRoot = Join-Path $vsPath 'Common7/IDE/CommonExtensions/Microsoft/CMake'
        foreach ($relativePath in @('CMake/bin', 'Ninja')) {
            $toolDirectory = Join-Path $cmakeRoot $relativePath
            if (Test-Path -LiteralPath $toolDirectory) {
                $env:PATH += ";$toolDirectory"
            }
        }
    }
    foreach ($tool in @('cmake', 'ninja', 'git')) {
        if (-not (Get-Command $tool -CommandType Application -ErrorAction SilentlyContinue)) {
            throw "Missing tool: $tool. Install CMake 3.21+, Ninja and Git."
        }
    }
}
