"""Read window identity and visibility for a verified app on this private desktop."""

import ctypes
import json
import sys

import win32gui
import win32process

from isolated_desktop import check_pid

pid = int(sys.argv[1])
check_pid(pid)
is_hung = ctypes.WinDLL("user32").IsHungAppWindow
is_hung.argtypes = [ctypes.c_void_p]
is_hung.restype = ctypes.c_int
windows = []


def record(hwnd, _):
    if win32process.GetWindowThreadProcessId(hwnd)[1] == pid:
        windows.append({
            "hwnd": hwnd,
            "class": win32gui.GetClassName(hwnd),
            "title": win32gui.GetWindowText(hwnd),
            "visible": bool(win32gui.IsWindowVisible(hwnd)),
            "hung": bool(is_hung(hwnd)),
            "rect": win32gui.GetWindowRect(hwnd),
        })


win32gui.EnumWindows(record, None)
print(json.dumps(windows, ensure_ascii=True))
