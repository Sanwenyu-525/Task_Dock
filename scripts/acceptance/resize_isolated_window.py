"""用 Windows 窗口管理验证窄窗，始终限制在本轮验收进程。"""

import ctypes
import sys
from ctypes import wintypes

import win32con
import win32gui
import win32process
from isolated_desktop import check_pid


def resize(pid: int, title: str, width: int, height: int) -> None:
    check_pid(pid)
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]
    user32.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
    user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    user32.GetDpiForWindow.argtypes = [wintypes.HWND]
    user32.GetDpiForWindow.restype = wintypes.UINT
    candidates = []

    def collect(hwnd, _):
        if win32process.GetWindowThreadProcessId(hwnd)[1] != pid or not win32gui.IsWindowVisible(hwnd):
            return True
        if win32gui.GetWindowText(hwnd) == title:
            candidates.append(hwnd)
        return True

    win32gui.EnumWindows(collect, None)
    if len(candidates) != 1:
        raise RuntimeError("无法唯一确认本轮需要调整尺寸的窗口")
    hwnd = candidates[0]
    if win32process.GetWindowThreadProcessId(hwnd)[1] != pid:
        raise RuntimeError("验收窗口已改变")
    before = win32gui.GetWindowRect(hwnd)
    _, _, client_width, client_height = win32gui.GetClientRect(hwnd)
    dpi = user32.GetDpiForWindow(hwnd)
    outer_width = round(width * dpi / 96) + (before[2] - before[0] - client_width)
    outer_height = round(height * dpi / 96) + (before[3] - before[1] - client_height)
    win32gui.SetWindowPos(
        hwnd, 0, 0, 0, outer_width, outer_height,
        win32con.SWP_NOACTIVATE | win32con.SWP_NOMOVE | win32con.SWP_NOZORDER,
    )
    print(f"{win32gui.GetWindowText(hwnd)} / DPI {dpi} / {before} -> {win32gui.GetWindowRect(hwnd)}")


if __name__ == "__main__":
    pid_arg, title_arg, width_arg, height_arg = sys.argv[1:]
    resize(int(pid_arg), title_arg, int(width_arg), int(height_arg))
