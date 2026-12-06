# A Dev watcher started by the old interactive launcher has no build mutex.
# Match its absolute Tauri CLI path and package so other projects can keep running.
param([Parameter(Mandatory)][scriptblock]$CheckCaller)

$cliPattern = '^\s*(?:"[^"]+"|\S+)\s+(?:"(?<root>[^"]+?)[\\/]node_modules[\\/]@tauri-apps[\\/]cli[\\/]tauri\.js"|(?<root>\S+?)[\\/]node_modules[\\/]@tauri-apps[\\/]cli[\\/]tauri\.js)\s+dev(?:\s|$)'
$watchers = Get-CimInstance Win32_Process -Filter "Name='node.exe' AND CommandLine LIKE '%tauri.js%dev%'"
foreach ($watcher in $watchers) {
    if ($watcher.CommandLine -notmatch $cliPattern) { continue }
    $package = Join-Path $Matches.root 'package.json'
    if (!(Test-Path -LiteralPath $package -PathType Leaf)) { continue }
    if ((Get-Content -LiteralPath $package -Raw -Encoding UTF8 | ConvertFrom-Json).name -ne 'task-dock') { continue }

    $process = Get-Process -Id $watcher.ProcessId -ErrorAction SilentlyContinue
    if (!$process) { continue }
    try {
        # Keep the original process handle. A recycled PID must never prolong the wait.
        if ($process.HasExited -or [Math]::Abs(($process.StartTime - $watcher.CreationDate).TotalMilliseconds) -gt 1) { continue }
        [Console]::Error.WriteLine("Waiting for the running Task Dock Dev watcher (PID $($process.Id)) to exit.")
        while (!$process.WaitForExit(250)) { & $CheckCaller }
    } finally {
        $process.Dispose()
    }
}
