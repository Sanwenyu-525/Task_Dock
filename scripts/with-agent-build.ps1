# Run one foreground Agent build across Windows checkouts and sessions.
# Exit 75 means the shared slot was busy and the command did not start.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($args.Count -eq 0) {
    throw 'Usage: with-agent-build.ps1 executable [arguments...]'
}

$nativeArgs = $null
if ($args[0] -eq '--native-argv') {
    $executable = $args[1]
    $nativeArgs = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($args[2].Substring(1)))
} else {
    $executable = $args[0]
    $buildArgs = @($args | Select-Object -Skip 1)
}
$command = Get-Command -Name $executable -CommandType Application -ErrorAction Stop | Select-Object -First 1
$previous = $env:TASKDOCK_AGENT_BUILD_CONTEXT
$slot = $null
# A foreground child may invoke another guarded script (for example npm -> Tauri).
# Its parent's live handle lets it acquire a separate slot shared by siblings.
if ($previous -match '^[0-9a-f]{32}$') {
    [void][System.Threading.Mutex]::TryOpenExisting("Global\TaskDock.AgentHeavyBuild.$previous", [ref]$slot)
}
if ($null -eq $slot) {
    $slot = [System.Threading.Mutex]::new($false, 'Global\TaskDock.AgentHeavyBuild')
}
$acquired = $false
$childSlot = $null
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

    $context = [guid]::NewGuid().ToString('N')
    $childSlot = [System.Threading.Mutex]::new($false, "Global\TaskDock.AgentHeavyBuild.$context")
    $env:TASKDOCK_AGENT_BUILD_CONTEXT = $context
    if ($null -ne $nativeArgs) {
        $start = [Diagnostics.ProcessStartInfo]::new($command.Source, $nativeArgs)
        $start.UseShellExecute = $false
        $start.WorkingDirectory = $PWD.ProviderPath
        $child = [Diagnostics.Process]::Start($start)
        try {
            $child.WaitForExit()
            exit $child.ExitCode
        } finally {
            $child.Dispose()
        }
    }
    & $command.Source @buildArgs
    exit $LASTEXITCODE
} finally {
    $env:TASKDOCK_AGENT_BUILD_CONTEXT = $previous
    if ($null -ne $childSlot) { $childSlot.Dispose() }
    if ($acquired) {
        $slot.ReleaseMutex()
    }
    $slot.Dispose()
}
