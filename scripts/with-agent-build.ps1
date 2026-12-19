# Serialize foreground builds across Windows checkouts and sessions.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$manual = $args.Count -gt 0 -and $args[0] -eq '--manual'
if ($manual) { $args = @($args | Select-Object -Skip 1) }
$devRuntime = $args.Count -gt 0 -and $args[0] -eq '--dev-runtime'
if ($devRuntime) { $args = @($args | Select-Object -Skip 1) }
$devWatcher = $args.Count -gt 0 -and $args[0] -eq '--dev-watcher'
if ($devWatcher) { $args = @($args | Select-Object -Skip 1) }
$devSession = $null
if ($args.Count -gt 0 -and $args[0] -eq '--dev-session') {
    if ($args.Count -lt 3 -or $args[1] -cnotmatch '^[0-9a-f]{32}$') { throw 'Invalid Dev session.' }
    $devSession = $args[1]
    $args = @($args | Select-Object -Skip 2)
}
if ($args.Count -eq 0 -or ($manual -and ($devRuntime -or $devWatcher)) -or ($devWatcher -and ($devRuntime -or $devSession))) {
    throw 'Usage: with-agent-build.ps1 [--manual | --dev-runtime | --dev-watcher] executable [arguments...]'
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

# Start suspended so even a fast child cannot escape the kill-on-close job.
# PowerShell finally handles normal cancellation; the OS handles forced termination.
if (-not ('TaskDockBuildProcess' -as [type])) { Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public sealed class TaskDockBuildProcess : IDisposable {
    [StructLayout(LayoutKind.Sequential)] struct Startup {
        public int size; public IntPtr reserved, desktop, title;
        public int x, y, width, height, charsX, charsY, fill, flags;
        public short show, reservedSize; public IntPtr reservedData, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }
    [StructLayout(LayoutKind.Sequential)] struct Limits {
        public long processTime, jobTime; public uint flags;
        public UIntPtr minWorking, maxWorking; public uint activeLimit;
        public UIntPtr affinity; public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct JobLimits {
        public Limits basic; public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
        public long userTime, kernelTime, periodUserTime, periodKernelTime;
        public uint pageFaults, total, active, terminated;
    }
    [StructLayout(LayoutKind.Sequential)] struct BasicProcess {
        public IntPtr reserved1, peb, reserved2, reserved3, pid, parentPid;
    }
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, ref BasicProcess info, int size, out int returned);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting data, int size, IntPtr length);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool CreateProcess(string app, StringBuilder line, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string cwd, ref Startup startup, out ProcessInfo info);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out int code);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr handle, out long creation, out long exit, out long kernel, out long user);
    IntPtr job, process;
    EventWaitHandle managedWatcher;
    public static Process Parent() {
        using (var current = Process.GetCurrentProcess()) {
            var info = new BasicProcess(); int returned;
            if (NtQueryInformationProcess(current.Handle, 0, ref info, Marshal.SizeOf(info), out returned) != 0) throw new Win32Exception();
            try {
                var parent = Process.GetProcessById(info.parentPid.ToInt32());
                // Opening and retaining the handle prevents PID reuse from reviving a dead parent.
                var handle = parent.Handle;
                if (parent.StartTime > current.StartTime) { parent.Dispose(); return null; }
                return parent;
            } catch (ArgumentException) { return null; }
        }
    }
    public TaskDockBuildProcess(string executable, string arguments, string cwd, string jobName, string watcherMarker) {
        job = CreateJobObject(IntPtr.Zero, jobName);
        if (job == IntPtr.Zero) throw new Win32Exception();
        try {
            // A forced wrapper exit can abandon the mutex before its job finishes dying.
            // The next owner drains that named job before it starts another process.
            if (!JobIsEmpty) {
                if (!TerminateJobObject(job, 1)) throw new Win32Exception();
                while (!JobIsEmpty) Thread.Sleep(20);
            }
            var limits = new JobLimits(); limits.basic.flags = 0x2000;
            if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits))) throw new Win32Exception();
            var startup = new Startup(); startup.size = Marshal.SizeOf(startup); startup.flags = 0x100;
            startup.input = GetStdHandle(-10); startup.output = GetStdHandle(-11); startup.error = GetStdHandle(-12);
            ProcessInfo info;
            if (!CreateProcess(executable, new StringBuilder("\"" + executable + "\" " + arguments), IntPtr.Zero, IntPtr.Zero, true, 4, IntPtr.Zero, cwd, ref startup, out info)) throw new Win32Exception();
            process = info.process;
            try {
                if (!AssignProcessToJobObject(job, process)) throw new Win32Exception();
                if (!String.IsNullOrEmpty(watcherMarker)) {
                    long creation, exit, kernel, user;
                    if (!GetProcessTimes(process, out creation, out exit, out kernel, out user)) throw new Win32Exception();
                    bool isNew;
                    managedWatcher = new EventWaitHandle(true, EventResetMode.ManualReset,
                        watcherMarker + "." + info.pid + "." + creation, out isNew);
                    if (!isNew) throw new InvalidOperationException("Managed watcher marker already exists.");
                }
                if (ResumeThread(info.thread) == UInt32.MaxValue) throw new Win32Exception();
            } catch { TerminateProcess(process, 1); throw; }
            finally { CloseHandle(info.thread); }
        } catch { Dispose(); throw; }
    }
    static bool IsEmpty(IntPtr handle) {
        Accounting data;
        if (!QueryInformationJobObject(handle, 1, out data, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero)) throw new Win32Exception();
        return data.active == 0;
    }
    bool JobIsEmpty { get { return IsEmpty(job); } }
    public static bool WaitForDrain(string jobName, Process caller) {
        var deadline = Stopwatch.StartNew();
        while (!caller.HasExited) {
            // Do not keep an extra Job handle while waiting: it can prevent the
            // old owner's KILL_ON_JOB_CLOSE from terminating its runtime.
            var tracked = CreateJobObject(IntPtr.Zero, jobName);
            if (tracked == IntPtr.Zero) throw new Win32Exception();
            try { if (IsEmpty(tracked)) return !caller.HasExited; }
            finally { CloseHandle(tracked); }
            if (deadline.ElapsedMilliseconds >= 5000)
                throw new TimeoutException("Previous Dev runtime did not exit; the new build was not started.");
            Thread.Sleep(20);
        }
        return false;
    }
    public bool HasExited { get { return WaitForSingleObject(process, 0) == 0; } }
    public int ExitCode { get { int code; if (!GetExitCodeProcess(process, out code)) throw new Win32Exception(); return code; } }
    public void Dispose() {
        if (job != IntPtr.Zero) {
            TerminateJobObject(job, 1);
            while (!JobIsEmpty) Thread.Sleep(20);
            CloseHandle(job); job = IntPtr.Zero;
        }
        if (managedWatcher != null) { managedWatcher.Dispose(); managedWatcher = null; }
        if (process != IntPtr.Zero) { CloseHandle(process); process = IntPtr.Zero; }
    }
}
'@
}

function Enter-Mutex($mutex, $timeout) {
    try { return $mutex.WaitOne($timeout) }
    catch [System.Threading.AbandonedMutexException] { return $true }
}
function Quote-NativeArgument([string]$value) {
    if ($value -and $value -notmatch '[\s"]') { return $value }
    return '"' + [regex]::Replace([regex]::Replace($value, '(\\*)"', '$1$1\"'), '(\\+)$', '$1$1') + '"'
}

function Start-TrackedChild([string]$jobName, [string]$watcherMarker = '') {
    $line = $nativeArgs
    if ($null -eq $line) { $line = ($buildArgs | ForEach-Object { Quote-NativeArgument $_ }) -join ' ' }
    $source = $command.Source
    if ([IO.Path]::GetExtension($source) -in @('.cmd', '.bat')) {
        $line = '/d /s /c ""' + $source + '" ' + $line + '"'
        $source = $env:ComSpec
    }
    return [TaskDockBuildProcess]::new($source, $line, $PWD.ProviderPath, $jobName, $watcherMarker)
}

function Enter-DevSession([string]$name, $caller) {
    $mutex = [System.Threading.Mutex]::new($false, "$name.Gate")
    $held = $false
    $ready = $false
    $announcedWait = $false
    try {
        while (!$caller.HasExited) {
            if (Enter-Mutex $mutex 100) { $held = $true; break }
            if (!$announcedWait) {
                [Console]::Error.WriteLine('Waiting for this Dev session to finish its previous phase.')
                $announcedWait = $true
            }
        }
        if ($held -and [TaskDockBuildProcess]::WaitForDrain("$name.Runtime", $caller)) {
            $ready = $true
            return $mutex
        }
    } finally {
        if (!$ready) {
            if ($held) { $mutex.ReleaseMutex() }
            $mutex.Dispose()
        }
    }
}

$parent = [TaskDockBuildProcess]::Parent()
$previous = $env:TASKDOCK_AGENT_BUILD_CONTEXT
$sessionGate = $null
$sessionName = $null
if ($devSession) {
    if ($null -eq $parent -or $parent.HasExited) { exit 130 }
    $sessionName = "Global\TaskDock.AgentHeavyBuild.DevSession.$devSession"
    $sessionGate = Enter-DevSession $sessionName $parent
    if ($null -eq $sessionGate) { $parent.Dispose(); exit 130 }
}
if ($devRuntime -or $devWatcher) {
    # Start lifetime-only children outside the compile Job. An existing Job
    # would be inherited and could end the Dev process with a build.
    $runtime = $null
    try {
        if ($null -eq $parent -or $parent.HasExited) { exit 130 }
        $env:TASKDOCK_AGENT_BUILD_CONTEXT = $null
        $marker = ''
        $runtimeJob = if ($devWatcher) {
            $marker = 'Global\TaskDock.AgentHeavyBuild.ManagedDev'
            "Global\TaskDock.AgentHeavyBuild.DevWatcher." + [guid]::NewGuid().ToString('N')
        } elseif ($sessionName) { "$sessionName.Runtime" }
        else { "Global\TaskDock.AgentHeavyBuild.DevRuntime." + [guid]::NewGuid().ToString('N') }
        $runtime = Start-TrackedChild $runtimeJob $marker
        while (!$runtime.HasExited) {
            if ($parent.HasExited) { exit 130 }
            Start-Sleep -Milliseconds 100
        }
        exit $runtime.ExitCode
    } finally {
        if ($null -ne $runtime) { $runtime.Dispose() }
        $env:TASKDOCK_AGENT_BUILD_CONTEXT = $previous
        if ($null -ne $sessionGate) { $sessionGate.ReleaseMutex(); $sessionGate.Dispose() }
        if ($null -ne $parent) { $parent.Dispose() }
    }
}
$slotName = 'Global\TaskDock.AgentHeavyBuild'
$slot = $null
# A live parent's context is a separate sibling slot, avoiding recursive deadlock.
if ($previous -match '^[0-9a-f]{32}$') {
    if ([System.Threading.Mutex]::TryOpenExisting("$slotName.$previous", [ref]$slot)) { $slotName += ".$previous" }
}
if ($null -eq $slot) { $slot = [System.Threading.Mutex]::new($false, $slotName) }
$gate = [System.Threading.Mutex]::new($false, "$slotName.Admission")
$waiting = $null
$childSlot = $null
$child = $null
$acquired = $false
$announced = $false
$legacyChecked = $slotName -ne 'Global\TaskDock.AgentHeavyBuild'
try {
    while (-not $acquired) {
        if ($null -eq $parent -or $parent.HasExited) { exit 130 }
        if (Enter-Mutex $gate 100) {
            try {
                if ($manual -and $null -eq $waiting) {
                    $waiting = [System.Threading.EventWaitHandle]::new($false, [System.Threading.EventResetMode]::ManualReset, "$slotName.ManualWaiting")
                }
                $pending = $null
                $manualWaiting = [System.Threading.EventWaitHandle]::TryOpenExisting("$slotName.ManualWaiting", [ref]$pending)
                if ($null -ne $pending) { $pending.Dispose() }
                if ($legacyChecked -and ($manual -or -not $manualWaiting)) { $acquired = Enter-Mutex $slot 0 }
                if ($acquired -and $null -ne $waiting) { $waiting.Dispose(); $waiting = $null }
            } finally { $gate.ReleaseMutex() }
        }
        if (-not $legacyChecked -and (-not $manual -or $null -ne $waiting)) {
            & (Join-Path $PSScriptRoot 'wait-legacy-dev.ps1') -CheckCaller {
                if ($null -eq $parent -or $parent.HasExited) { throw [OperationCanceledException]::new('Build caller exited.') }
            }
            $legacyChecked = $true
            continue
        }
        if (-not $acquired) {
            if (-not $announced) {
                $kind = if ($manual) { 'manual priority' } else { 'background' }
                [Console]::Error.WriteLine("Waiting for the shared heavy build slot ($kind).")
                $announced = $true
            }
            Start-Sleep -Milliseconds 100
        }
    }

    if ($parent.HasExited) { exit 130 }
    # 构建准入只看物理内存使用率：低于 85% 即可启动，达到或超过 85% 等回落。
    $memoryAnnounced = $false
    while ($true) {
        if ($null -eq $parent -or $parent.HasExited) { exit 130 }
        $memoryPercent = $null
        try {
            $os = Get-CimInstance Win32_OperatingSystem -Property FreePhysicalMemory, TotalVisibleMemorySize -ErrorAction Stop
            if ($os.TotalVisibleMemorySize -gt 0) {
                $memoryPercent = (1 - [double]$os.FreePhysicalMemory / [double]$os.TotalVisibleMemorySize) * 100
            }
        } catch {
            # 查询失败时不拦构建（例如 CIM 服务暂不可用）。
            $memoryPercent = $null
        }
        if ($null -eq $memoryPercent -or $memoryPercent -lt 85) { break }
        if (-not $memoryAnnounced) {
            [Console]::Error.WriteLine(('Waiting for physical memory usage to drop below 85% (currently {0:N0}%).' -f $memoryPercent))
            $memoryAnnounced = $true
        }
        Start-Sleep -Seconds 2
    }
    $context = [guid]::NewGuid().ToString('N')
    $childSlot = [System.Threading.Mutex]::new($false, "Global\TaskDock.AgentHeavyBuild.$context")
    $env:TASKDOCK_AGENT_BUILD_CONTEXT = $context
    $child = Start-TrackedChild "$slotName.Running"
    while (-not $child.HasExited) {
        if ($parent.HasExited) { exit 130 }
        Start-Sleep -Milliseconds 100
    }
    exit $child.ExitCode
} finally {
    # Keep the slot until all descendants have stopped, including on Ctrl+C.
    if ($null -ne $child) { $child.Dispose() }
    $env:TASKDOCK_AGENT_BUILD_CONTEXT = $previous
    if ($null -ne $waiting) { $waiting.Dispose() }
    if ($null -ne $childSlot) { $childSlot.Dispose() }
    if ($acquired) { $slot.ReleaseMutex() }
    $gate.Dispose()
    $slot.Dispose()
    if ($null -ne $sessionGate) { $sessionGate.ReleaseMutex(); $sessionGate.Dispose() }
    if ($null -ne $parent) { $parent.Dispose() }
}
