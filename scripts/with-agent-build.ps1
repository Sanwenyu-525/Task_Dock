# Run one foreground Agent build across Windows checkouts and sessions.
# Exit 75 means the shared slot was busy and the command did not start.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($args.Count -eq 0) {
    throw 'Usage: with-agent-build.ps1 executable [arguments...]'
}

$command = Get-Command -Name $args[0] -CommandType Application -ErrorAction Stop | Select-Object -First 1
$buildArgs = @($args | Select-Object -Skip 1)
$slot = [System.Threading.Mutex]::new($false, 'Global\TaskDock.AgentHeavyBuild')
$acquired = $false
try {
    try {
        $acquired = $slot.WaitOne(0)
    } catch [System.Threading.AbandonedMutexException] {
        $acquired = $true
    }
    if (-not $acquired) {
        [Console]::Error.WriteLine('Another Agent build is running. This command did not start.')
        exit 75
    }

    & $command.Source @buildArgs
    exit $LASTEXITCODE
} finally {
    if ($acquired) {
        $slot.ReleaseMutex()
    }
    $slot.Dispose()
}
