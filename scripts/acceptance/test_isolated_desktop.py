"""Windows integration test. Only create the test HWND after verifying its desktop."""
import os
from pathlib import Path
import socket
import subprocess
import sys
import unittest

import win32api
import win32con
import win32gui
import win32service

from isolated_desktop import check_desktop, check_port, run_isolated


LAUNCHER = Path(__file__).with_name("isolated_desktop.py")


def probe_window():
    current, _ = check_desktop()
    hwnd = win32gui.CreateWindow("STATIC", "Task Dock desktop isolation test",
                                 win32con.WS_POPUP | win32con.WS_VISIBLE, 0, 0, 40, 40,
                                 0, 0, 0, None)
    active = win32service.OpenInputDesktop(0, False, win32con.DESKTOP_READOBJECTS)
    try:
        thread = win32service.GetThreadDesktop(win32api.GetCurrentThreadId())
        try:
            if hwnd not in thread.EnumDesktopWindows():
                raise AssertionError("测试窗口未在验收桌面枚举到")
        finally:
            thread.Detach()
        if hwnd in active.EnumDesktopWindows():
            raise AssertionError("测试窗口出现在输入桌面")
        print(current, flush=True)
    finally:
        active.CloseDesktop()
        win32gui.DestroyWindow(hwnd)


class DesktopIsolation(unittest.TestCase):
    def test_missing_pywin32_stops_before_launch(self):
        result = subprocess.run([sys.executable, "-S", str(LAUNCHER), "--",
                                 sys.executable, "-c", "exit(41)"], capture_output=True)
        self.assertEqual(result.returncode, 2)
        self.assertIn(b"ENVIRONMENT BLOCKED", result.stderr)

    def test_same_command_runs_twice_on_separate_inactive_desktops(self):
        command = [sys.executable, str(LAUNCHER), "--", sys.executable, __file__, "--probe"]
        desktops = [subprocess.check_output(command, text=True, timeout=60).strip() for _ in range(2)]
        self.assertTrue(all(name.startswith("TaskDockAcceptance-") for name in desktops))
        self.assertNotEqual(*desktops)

    def test_incorrect_desktop_marker_blocks_the_command(self):
        result = subprocess.run([sys.executable, str(LAUNCHER), "--", sys.executable, "-c", "exit(41)"],
                                env={**os.environ, "TASK_DOCK_ACCEPTANCE_DESKTOP": "wrong-desktop"})
        self.assertEqual(result.returncode, 2)

    def test_only_connects_to_own_listener(self):
        with socket.socket() as external:
            external.bind(("127.0.0.1", 0))
            external.listen()
            command = [sys.executable, __file__, "--ports", str(external.getsockname()[1])]
            self.assertEqual(run_isolated(command), 0)

    def test_exit_status_reaches_caller(self):
        self.assertEqual(run_isolated([sys.executable, "-c", "exit(41)"]), 41)


if __name__ == "__main__":
    if sys.argv[1:] == ["--probe"]:
        probe_window()
    elif sys.argv[1:2] == ["--ports"]:
        with socket.socket() as own:
            own.bind(("127.0.0.1", 0))
            own.listen()
            check_port(own.getsockname()[1])
            try:
                check_port(int(sys.argv[2]))
            except RuntimeError:
                pass
            else:
                raise AssertionError("接受了验收进程树以外的监听端口")
    else:
        unittest.main()
