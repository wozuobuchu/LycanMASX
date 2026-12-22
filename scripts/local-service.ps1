[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)][ValidateSet('run', 'stop', 'signal')][string]$Action,
    [Parameter(Mandatory, Position = 1)][string]$ProjectRoot,
    [int]$TargetId,
    [string]$ResultFile
)

$ErrorActionPreference = 'Stop'

# Signal from a disposable PowerShell process so the caller keeps its console.
if ($Action -eq 'signal') {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ServiceConsole {
    [DllImport("kernel32.dll")] public static extern bool FreeConsole();
    [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AttachConsole(uint pid);
    [DllImport("kernel32.dll")] public static extern uint GetConsoleProcessList([Out] uint[] ids, uint capacity);
    [DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool ignore);
    [DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint type, uint group);
}
'@
    [void][ServiceConsole]::FreeConsole()
    if (-not [ServiceConsole]::AttachConsole($TargetId)) { exit 1 }
    $members = New-Object 'uint32[]' 2
    if ([ServiceConsole]::GetConsoleProcessList($members, 2) -ne 2 -or $members -notcontains $TargetId -or $members -notcontains $PID) { exit 1 }
    if (-not [ServiceConsole]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)) { exit 1 }
    if (-not [ServiceConsole]::GenerateConsoleCtrlEvent(0, 0)) { exit 1 }
    exit 0
}

function Test-Listener([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try { $client.Connect('127.0.0.1', $Port); return $true }
    catch [System.Net.Sockets.SocketException] { return $false }
    finally { $client.Dispose() }
}

function Find-FrontendNodeCommand {
    $nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($nodeCommand) { return $nodeCommand.Source }

    foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
        if ($base) {
            $candidate = Join-Path $base 'nodejs/node.exe'
            if ([IO.File]::Exists($candidate)) { return $candidate }
        }
    }

    # An ordinary PowerShell session may not inherit the app's bundled Node directory.
    if (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) {
        $packages = Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' -ErrorAction SilentlyContinue |
            Sort-Object { [version]$_.Version } -Descending
        foreach ($package in $packages) {
            if ($package.InstallLocation) {
                $candidate = Join-Path $package.InstallLocation 'dependencies/node/bin/node.exe'
                if ([IO.File]::Exists($candidate)) { return $candidate }
            }
        }
    }
    throw 'Node.js was not found. Install Node.js 22.13+ (22.x) or 24+, then reopen PowerShell and run the frontend again.'
}

function Resolve-FrontendNode([string]$ProjectRoot) {
    # A version manager such as Volta selects Node by working directory and dispatches by executable name.
    Push-Location -LiteralPath $ProjectRoot
    try {
        $command = Find-FrontendNodeCommand
        # Keep stdout ASCII even when Windows PowerShell uses a legacy console code page.
        $encoded = & $command -p 'encodeURIComponent(process.execPath)'
        if ($LASTEXITCODE -ne 0 -or $encoded -isnot [string] -or -not $encoded) {
            throw "Could not resolve the Node.js executable from $command."
        }
        $path = [Uri]::UnescapeDataString($encoded)
        if (-not [IO.Path]::IsPathRooted($path) -or -not [IO.File]::Exists($path)) {
            throw "Node.js reported an invalid executable path: $path"
        }
        return $path
    } finally {
        Pop-Location
    }
}

function Stop-OwnedService([Diagnostics.Process]$Process) {
    if ($Process.HasExited) { return }
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $PSCommandPath signal $ProjectRoot -TargetId $Process.Id
    if ($LASTEXITCODE -ne 0 -and -not $Process.HasExited) {
        if ($backend) { throw 'Could not signal the private server console. The instance record has been kept.' }
        # If a Vite helper shares the console, target only the recorded Node process.
        $Process.Kill()
    }
    if (-not $Process.WaitForExit(35000)) { throw 'Service is still stopping. Retry stop after checking the logs.' }
    if ($backend -and $Process.ExitCode -ne 0) { throw "Server exited with code $($Process.ExitCode). See $runtime." }
}

$backend = (Split-Path -Leaf $ProjectRoot) -eq 'src_backend'
$port = if ($backend) { 28471 } else { 5173 }
$url = if ($backend) { "ws://127.0.0.1:$port/ws/game" } else { "http://127.0.0.1:$port/" }
$runtime = Join-Path $ProjectRoot 'build/run/windows'
$record = Join-Path $runtime 'instance.json'
$frontendExe = Join-Path $runtime 'LycanMASX.Frontend.exe'
[void][IO.Directory]::CreateDirectory($runtime)

# Launch the manager in a separate hidden console so neither service can inherit a caller's pipes.
if ($Action -eq 'run' -and -not $ResultFile) {
    $resultPath = Join-Path $runtime ([IO.Path]::GetRandomFileName())
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = (Get-Command powershell.exe -CommandType Application | Select-Object -First 1).Source
    $start.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" run "{1}" -ResultFile "{2}"' -f $PSCommandPath, $ProjectRoot, $resultPath
    $start.UseShellExecute = $true
    $start.WindowStyle = 'Hidden'
    $worker = [Diagnostics.Process]::Start($start)
    try {
        # Wait only for readiness reported by this manager, not for the service it started.
        $worker.WaitForExit()
        if (-not [IO.File]::Exists($resultPath)) { throw "Service manager exited without reporting startup (exit $($worker.ExitCode))." }
        $message = [IO.File]::ReadAllText($resultPath)
        if ($worker.ExitCode -ne 0) { throw $message }
        Write-Output $message
    } finally {
        $worker.Dispose()
        [IO.File]::Delete($resultPath)
    }
    return
}

$lock = $null
try {
    $lock = [IO.File]::Open((Join-Path $runtime 'manager.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    if (Test-Path -LiteralPath $record) {
        $saved = Get-Content -LiteralPath $record -Raw | ConvertFrom-Json
        $instance = Get-Process -Id $saved.id -ErrorAction SilentlyContinue
        # Pin the process handle before comparing its birth time or sending a signal.
        if ($instance -and $instance.Handle -and $instance.StartTime.ToUniversalTime().Ticks.ToString() -eq $saved.started -and $instance.Path -eq $saved.path) {
            if ($Action -eq 'run') {
                if (-not $backend) {
                    # An instance started before the dedicated executable was introduced may still be healthy.
                    $probe = if ($instance.Path -eq $frontendExe) { $frontendExe } else { Resolve-FrontendNode $ProjectRoot }
                    & $probe (Join-Path $ProjectRoot 'scripts/dev-service.mjs') --check
                    if ($LASTEXITCODE -notin 0, 20) { throw 'Frontend probe could not run. The existing service has been left running.' }
                }
                if ($backend -or $LASTEXITCODE -eq 0) {
                    [IO.File]::WriteAllText($ResultFile, "Already running: $url (PID $($instance.Id))")
                    return
                }
            }
            Stop-OwnedService $instance
        }
        Remove-Item -LiteralPath $record
    }
    if ($Action -eq 'stop') { Write-Output "Stopped: $url"; return }

    $launch = @{
        WorkingDirectory = $ProjectRoot
        WindowStyle = 'Hidden'
        PassThru = $true
        RedirectStandardOutput = Join-Path $runtime 'stdout.log'
        RedirectStandardError = Join-Path $runtime 'stderr.log'
    }
    if ($backend) {
        $launch.FilePath = Join-Path $ProjectRoot 'build/release/bin/LycanMASX.exe'
        if (-not (Test-Path -LiteralPath $launch.FilePath -PathType Leaf)) { throw 'Run scripts/build-release.ps1 first.' }
    } else {
        if (-not (Test-Path -LiteralPath (Join-Path $ProjectRoot 'node_modules/vite/bin/vite.js') -PathType Leaf)) { throw 'Run scripts/download-env.ps1 first.' }
        $node = Resolve-FrontendNode $ProjectRoot
        $env:Path = (Split-Path -Parent $node) + ';' + $env:Path
        $launch.FilePath = $frontendExe
        $launch.ArgumentList = '--trace-exit scripts/dev-service.mjs'
    }
    if (Test-Listener $port) { throw "Port $port is already in use by another instance." }
    if ($backend) {
        $instance = Start-Process @launch
    } else {
        # Some desktop app launchers terminate all node.exe processes when cleaning up their own helpers.
        # Refresh the private copy under the manager lock, only after the previous instance has exited.
        if (-not [IO.File]::Exists($frontendExe) -or
            (Get-FileHash -LiteralPath $node).Hash -ne (Get-FileHash -LiteralPath $frontendExe).Hash) {
            [IO.File]::Copy($node, $frontendExe, $true)
        }
        foreach ($stream in 'stdout','stderr') {
            $log = Join-Path $runtime "$stream.log"
            if (Test-Path -LiteralPath $log) { Copy-Item -LiteralPath $log -Destination "$log.previous" -Force }
        }
        # Windows PowerShell passes file handles to Node. Keep native diagnostics after the manager exits.
        $launch.RedirectStandardInput = Join-Path $runtime 'stdin.empty'
        [IO.File]::WriteAllBytes($launch.RedirectStandardInput, [byte[]]@())
        $previousCI = $env:CI
        try {
            $env:CI = 'true'
            $instance = Start-Process @launch
        } finally {
            $env:CI = $previousCI
        }
    }
    try {
        $identity = @{ id = $instance.Id; started = $instance.StartTime.ToUniversalTime().Ticks.ToString(); path = $instance.Path }
        $identity | ConvertTo-Json | Set-Content -LiteralPath "$record.tmp" -Encoding UTF8
        [IO.File]::Move("$record.tmp", $record)
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        do {
            if ($instance.HasExited) { throw "Startup failed (exit $($instance.ExitCode)). See $runtime." }
            if (Test-Listener $port) {
                if (-not $backend) {
                    & $launch.FilePath (Join-Path $ProjectRoot 'scripts/dev-service.mjs') --check
                    if ($LASTEXITCODE -ne 0) { throw "Frontend not responding. See $runtime/health.log." }
                }
                [IO.File]::WriteAllText($ResultFile, "Running: $url (PID $($instance.Id))")
                return
            }
            Start-Sleep -Milliseconds 100
        } while ([DateTime]::UtcNow -lt $deadline)
        throw "Startup timed out. See $runtime."
    } catch {
        if (-not $instance.HasExited) { Stop-OwnedService $instance }
        if (Test-Path -LiteralPath $record) { Remove-Item -LiteralPath $record }
        throw
    }
} catch {
    if ($ResultFile) { [IO.File]::WriteAllText($ResultFile, $_.Exception.Message) }
    throw
} finally {
    if ($lock) { $lock.Dispose() }
}
