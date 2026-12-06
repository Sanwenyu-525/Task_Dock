# Serialize foreground builds across Windows checkouts and sessions.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$manual = $args.Count -gt 0 -and $args[0] -eq '--manual'
if ($manual) { $args = @($args | Select-Object -Skip 1) }
if ($args.Count -eq 0) { throw 'Usage: with-agent-build.ps1 [--manual] executable [arguments...]' }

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
    IntPtr job, process;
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
    public TaskDockBuildProcess(string executable, string arguments, string cwd, string jobName) {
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
                if (ResumeThread(info.thread) == UInt32.MaxValue) throw new Win32Exception();
            } catch { TerminateProcess(process, 1); throw; }
            finally { CloseHandle(info.thread); }
        } catch { Dispose(); throw; }
    }
    bool JobIsEmpty {
        get {
            Accounting data;
            if (!QueryInformationJobObject(job, 1, out data, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero)) throw new Win32Exception();
            return data.active == 0;
        }
    }
    public bool HasExited { get { return WaitForSingleObject(process, 0) == 0; } }
    public int ExitCode { get { int code; if (!GetExitCodeProcess(process, out code)) throw new Win32Exception(); return code; } }
    public void Dispose() {
        if (job != IntPtr.Zero) {
            TerminateJobObject(job, 1);
            while (!JobIsEmpty) Thread.Sleep(20);
            CloseHandle(job); job = IntPtr.Zero;
        }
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

$parent = [TaskDockBuildProcess]::Parent()
$previous = $env:TASKDOCK_AGENT_BUILD_CONTEXT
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
    $context = [guid]::NewGuid().ToString('N')
    $childSlot = [System.Threading.Mutex]::new($false, "Global\TaskDock.AgentHeavyBuild.$context")
    $env:TASKDOCK_AGENT_BUILD_CONTEXT = $context
    if ($null -eq $nativeArgs) { $nativeArgs = ($buildArgs | ForEach-Object { Quote-NativeArgument $_ }) -join ' ' }
    $source = $command.Source
    if ([IO.Path]::GetExtension($source) -in @('.cmd', '.bat')) {
        $nativeArgs = '/d /s /c ""' + $source + '" ' + $nativeArgs + '"'
        $source = $env:ComSpec
    }
    $child = [TaskDockBuildProcess]::new($source, $nativeArgs, $PWD.ProviderPath, "$slotName.Running")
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
    if ($null -ne $parent) { $parent.Dispose() }
}
