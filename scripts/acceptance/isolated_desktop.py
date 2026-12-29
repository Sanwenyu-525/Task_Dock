"""Run a Windows acceptance command and its children on a private Win32 desktop."""

import os
import ctypes
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
import subprocess
import sys
import uuid

if os.name != "nt":
    print("ENVIRONMENT BLOCKED: 独立 Win32 桌面需要 Windows", file=sys.stderr)
    sys.exit(2)

try:
    import msvcrt
    import win32api
    import win32con
    import win32event
    import win32job
    import win32process
    import win32service
except ImportError as error:
    print(f"ENVIRONMENT BLOCKED: 独立桌面启动器需要 Windows Python 和 pywin32 ({error})",
          file=sys.stderr)
    sys.exit(2)


MARKER = "TASK_DOCK_ACCEPTANCE_DESKTOP"


def desktop_name(desktop):
    return win32service.GetUserObjectInformation(desktop, win32service.UOI_NAME)


def check_desktop():
    thread = win32service.GetThreadDesktop(win32api.GetCurrentThreadId())
    try:
        current = desktop_name(thread)
    finally:
        thread.Detach()  # GetThreadDesktop returns a borrowed handle.
    active = win32service.OpenInputDesktop(0, False, win32con.DESKTOP_READOBJECTS)
    try:
        input_name = desktop_name(active)
    finally:
        active.CloseDesktop()
    if (current != os.environ.get(MARKER) or current.casefold() == input_name.casefold()
            or current.casefold() == "default"):
        raise RuntimeError("验收进程未进入指定的非活动桌面")
    return current, input_name


def run_isolated(command):
    name = "TaskDockAcceptance-" + uuid.uuid4().hex
    desktop = win32service.CreateDesktop(name, 0, win32con.GENERIC_ALL, None)
    # Closing this handle also releases surviving GUI and WebView2 children.
    job = win32job.CreateJobObject(None, name)
    process = thread = None
    std_handles = []
    try:
        limits = win32job.QueryInformationJobObject(job, win32job.JobObjectExtendedLimitInformation)
        limits["BasicLimitInformation"]["LimitFlags"] |= win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        win32job.SetInformationJobObject(job, win32job.JobObjectExtendedLimitInformation, limits)
        env = {**os.environ, MARKER: name}
        root = Path(__file__).resolve().parents[2] / "tmp" / "acceptance" / name
        env.setdefault("TASK_DOCK_DATA_DIR", str(root / "data"))
        env.setdefault("WEBVIEW2_USER_DATA_FOLDER", str(root / "webview2"))
        startup = win32process.STARTUPINFO()
        startup.lpDesktop = "WinSta0\\" + name
        startup.dwFlags = win32con.STARTF_USESTDHANDLES
        caller = win32api.GetCurrentProcess()
        for field, stream in (("hStdInput", sys.stdin), ("hStdOutput", sys.stdout), ("hStdError", sys.stderr)):
            handle = win32api.DuplicateHandle(caller, msvcrt.get_osfhandle(stream.fileno()), caller,
                                              0, True, win32con.DUPLICATE_SAME_ACCESS)
            std_handles.append(handle)
            setattr(startup, field, handle)
        args = [sys.executable, str(Path(__file__).resolve()), "--child", *command]
        flags = win32con.CREATE_SUSPENDED | win32con.CREATE_NO_WINDOW
        process, thread, _, _ = win32process.CreateProcess(
            sys.executable, subprocess.list2cmdline(args), None, None, True,
            flags, env, os.getcwd(), startup)
        try:
            win32job.AssignProcessToJobObject(job, process)
            win32process.ResumeThread(thread)
        except BaseException:
            win32process.TerminateProcess(process, 2)
            raise
        # A bounded wait also lets Python handle Ctrl+C and close the job.
        while win32event.WaitForSingleObject(process, 500) == win32event.WAIT_TIMEOUT:
            pass
        return win32process.GetExitCodeProcess(process)
    finally:
        job.Close()
        for handle in [thread, process, *std_handles]:
            if handle is not None:
                handle.Close()
        desktop.CloseDesktop()


def enter_for_script():
    """Re-execute the current Python acceptance driver before it touches any shared state."""
    if os.environ.get(MARKER):
        check_desktop()
    else:
        sys.exit(run_isolated([sys.executable, *sys.argv]))


def check_pid(pid):
    current, _ = check_desktop()
    job = win32job.OpenJobObject(win32job.JOB_OBJECT_QUERY, False, current)
    try:
        proc = win32api.OpenProcess(win32con.PROCESS_QUERY_INFORMATION, False, pid)
        try:
            if not win32job.IsProcessInJob(proc, job):
                raise RuntimeError(f"进程 {pid} 不属于本次验收")
        finally:
            proc.Close()
    finally:
        job.Close()


def spawn_owned(pid_file_arg, command):
    """Spawn an exact executable, suspended, in this already-verified desktop/Job.

    Publish identity only after assigning/checking the real candidate process.
    Never resume a process whose image, desktop launcher, or Job cannot be proven.
    """
    current, _ = check_desktop()
    check_pid(os.getpid())
    win32api.SetErrorMode(win32con.SEM_FAILCRITICALERRORS | win32con.SEM_NOGPFAULTERRORBOX)
    if not command:
        raise ValueError("Owned launch requires an executable")
    executable = Path(command[0])
    if not executable.is_absolute():
        raise ValueError("Owned launch requires an absolute executable path")
    executable = executable.resolve(strict=True)
    if not executable.is_file() or executable.suffix.casefold() != ".exe":
        raise ValueError("Owned launch requires an existing .exe")
    data_dir = Path(os.environ["TASK_DOCK_DATA_DIR"]).resolve()
    pid_file = Path(pid_file_arg)
    if (not pid_file.is_absolute() or pid_file.parent.resolve() != data_dir.parent
            or not pid_file.parent.is_dir() or pid_file.exists()):
        raise ValueError("Owned PID record must be a new file in the private run directory")

    job = win32job.OpenJobObject(win32job.JOB_OBJECT_QUERY | win32job.JOB_OBJECT_ASSIGN_PROCESS,
                                 False, current)
    process = thread = None
    std_handles = []
    finished = False
    try:
        startup = win32process.STARTUPINFO()
        startup.lpDesktop = "WinSta0\\" + current
        startup.dwFlags = win32con.STARTF_USESTDHANDLES
        caller = win32api.GetCurrentProcess()
        for field, stream in (("hStdInput", sys.stdin), ("hStdOutput", sys.stdout), ("hStdError", sys.stderr)):
            handle = win32api.DuplicateHandle(caller, msvcrt.get_osfhandle(stream.fileno()), caller,
                                              0, True, win32con.DUPLICATE_SAME_ACCESS)
            std_handles.append(handle)
            setattr(startup, field, handle)
        argv = [str(executable), *command[1:]]
        process, thread, pid, _ = win32process.CreateProcess(
            str(executable), subprocess.list2cmdline(argv), None, None, True,
            win32con.CREATE_SUSPENDED | win32con.CREATE_NO_WINDOW,
            dict(os.environ), os.getcwd(), startup)

        # Query the actual image of the still-suspended process, not an arbitrary matching name.
        image_path = ctypes.create_unicode_buffer(32768)
        length = ctypes.c_uint32(len(image_path))
        query = ctypes.WinDLL("kernel32", use_last_error=True).QueryFullProcessImageNameW
        query.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_uint32)]
        query.restype = ctypes.c_int
        if not query(int(process), 0, image_path, ctypes.byref(length)):
            raise ctypes.WinError(ctypes.get_last_error())
        observed = Path(image_path.value).resolve(strict=True)
        if os.path.normcase(str(observed)) != os.path.normcase(str(executable)):
            raise RuntimeError("Owned executable image mismatch")

        # Inherited membership is valid; otherwise assign explicitly while still suspended.
        if not win32job.IsProcessInJob(process, job):
            win32job.AssignProcessToJobObject(job, process)
        if not win32job.IsProcessInJob(process, job):
            raise RuntimeError("Candidate is not a member of this acceptance Job")
        # The outer launcher owns the lifetime handle. Holding this extra Job
        # handle while waiting on a long-lived candidate would prevent
        # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE from firing when the driver exits.
        job.Close()
        job = None
        record = {"pid": pid, "path": str(observed), "desktop": current,
                  "launcherPid": os.getpid(), "jobVerifiedBeforeResume": True,
                  "checkedAt": datetime.now(timezone.utc).isoformat()}
        # Exclusive creation: stale identity must not be reused/overwritten.
        with pid_file.open("x", encoding="utf-8") as stream:
            json.dump(record, stream)
            stream.flush()
        if win32process.ResumeThread(thread) != 1:
            raise RuntimeError("Owned candidate was not in the expected suspended state")
        while win32event.WaitForSingleObject(process, 500) == win32event.WAIT_TIMEOUT:
            pass
        result = win32process.GetExitCodeProcess(process)
        finished = True
        return result
    finally:
        try:
            if (process is not None and not finished and
                    win32event.WaitForSingleObject(process, 0) == win32event.WAIT_TIMEOUT):
                # This is the exact handle we created, never an external process-name lookup.
                win32process.TerminateProcess(process, 2)
        finally:
            for handle in [thread, process, *std_handles]:
                if handle is not None:
                    handle.Close()
            if job is not None:
                job.Close()


def check_port(port):
    """An open loopback port can belong to a completely different user's desktop."""
    if not 0 < port <= 65535:
        raise ValueError("无效的 CDP 端口")
    rows = subprocess.check_output(["netstat.exe", "-ano", "-p", "tcp"],
                                   creationflags=subprocess.CREATE_NO_WINDOW).splitlines()
    address = f"127.0.0.1:{port}".encode()
    owners = {int(cols[-1]) for row in rows if len(cols := row.split()) == 5
              and cols[1] == address and cols[2] == b"0.0.0.0:0"}
    if len(owners) != 1:
        raise RuntimeError(f"无法确认本轮回环端口 {port} 的监听进程")
    check_pid(owners.pop())


def main(args):
    if args == ["--check"]:
        check_desktop()
        return 0
    if len(args) == 2 and args[0] == "--check-port":
        check_port(int(args[1]))
        return 0
    if len(args) == 2 and args[0] == "--check-pid":
        check_pid(int(args[1]))
        return 0
    if len(args) >= 3 and args[0] == "--spawn-owned":
        return spawn_owned(args[1], args[2:])
    if len(args) < 2 or args[0] not in ("--", "--child"):
        raise ValueError("用法: python scripts/acceptance/isolated_desktop.py -- <exe> [args...]")
    command = args[1:]
    if args[0] == "--child" or os.environ.get(MARKER):
        current, active = check_desktop()
        # Report loader failures via exit codes instead of an interactive Windows dialog.
        win32api.SetErrorMode(win32con.SEM_FAILCRITICALERRORS | win32con.SEM_NOGPFAULTERRORBOX)
        print(f"验收桌面 {current} / 输入桌面 {active}", file=sys.stderr, flush=True)
        executable = shutil.which(command[0])
        if not executable:
            raise FileNotFoundError(command[0])
        argv = [executable, *command[1:]]
        if Path(executable).name.lower() in {"cargo.exe", "rustc.exe"}:
            guard = Path(__file__).resolve().parents[1] / "agent-build-command.mjs"
            argv = ["node", str(guard), "exec", *argv]
        return subprocess.run(argv, stdin=sys.stdin, stdout=sys.stdout,
                              stderr=sys.stderr, creationflags=subprocess.CREATE_NO_WINDOW).returncode
    return run_isolated(command)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as exc:
        print(f"ENVIRONMENT BLOCKED: {exc}", file=sys.stderr)
        sys.exit(2)
