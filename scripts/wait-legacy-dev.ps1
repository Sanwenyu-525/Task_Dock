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
        # The supervisor publishes this exact live process before starting it.
        # Managed watchers acquire the build lock for compilation themselves.
        $marker = $null
        $key = "Global\TaskDock.AgentHeavyBuild.ManagedDev.$($process.Id).$($process.StartTime.ToFileTimeUtc())"
        if ([System.Threading.EventWaitHandle]::TryOpenExisting($key, [ref]$marker)) {
            $marker.Dispose()
            continue
        }
        [Console]::Error.WriteLine("Waiting for the running Task Dock Dev watcher (PID $($process.Id)) to exit.")
        while (!$process.WaitForExit(250)) {
            & $CheckCaller
            # Enumeration can see a just-created suspended watcher before its
            # supervisor registers the marker but cannot see it running yet.
            if ([System.Threading.EventWaitHandle]::TryOpenExisting($key, [ref]$marker)) {
                $marker.Dispose()
                break
            }
        }
    } finally {
        $process.Dispose()
    }
}
