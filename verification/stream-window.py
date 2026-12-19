"""Check one benchmark window. Never activate it during a measurement or read its contents."""
import ctypes as c
from ctypes import wintypes as w
import json
import sys
import time

u = c.WinDLL("user32")
dwm = c.WinDLL("dwmapi")
u.GetForegroundWindow.restype = u.WindowFromPoint.restype = u.GetAncestor.restype = w.HWND
u.WindowFromPoint.argtypes = [w.POINT]
u.GetAncestor.argtypes = [w.HWND, w.UINT]
u.SetThreadDpiAwarenessContext.restype = c.c_void_p


def pid(handle):
    value = w.DWORD()
    if handle:
        u.GetWindowThreadProcessId(w.HWND(handle), c.byref(value))
    return value.value


def sample(handle):
    window = w.HWND(handle)
    foreground = u.GetForegroundWindow()
    rect, cloak = w.RECT(), w.DWORD()
    shown = bool(u.IsWindowVisible(window))
    minimized = bool(u.IsIconic(window))
    visible = 0
    bounds = None
    if u.GetWindowRect(window, c.byref(rect)):
        width, height = rect.right - rect.left, rect.bottom - rect.top
        bounds = [rect.left, rect.top, width, height]
        if shown and not minimized and width > 0 and height > 0:
            for i in (1, 3, 5, 7, 9):
                for j in (1, 3, 5, 7, 9):
                    point = w.POINT(rect.left + i * width // 10, rect.top + j * height // 10)
                    hit = u.WindowFromPoint(point)
                    if hit and u.GetAncestor(hit, 2) == handle:
                        visible += 1
    # DWMWA_CLOAKED. A missing result is not proof of visibility.
    error = dwm.DwmGetWindowAttribute(window, 14, c.byref(cloak), c.sizeof(cloak))
    return dict(time=time.time_ns() // 1_000_000, hwnd=handle, pid=pid(handle),
                foreground=foreground, fgPid=pid(foreground), shown=shown, minimized=minimized,
                cloaked=None if error else cloak.value, visible=visible, bounds=bounds)


if __name__ == "__main__":
    target = int(sys.argv[1])
    if not target:
        raise ValueError("Missing benchmark window")
    u.SetThreadDpiAwarenessContext(c.c_void_p(-4))
    owner = int(sys.argv[2])
    if not owner or pid(target) != owner:
        raise ValueError("Unexpected test window process")
    # Electron can report focus while an unrelated process is in front.
    # Ask Windows once at admission, only on an idle desktop. A refused
    # request does not count as a sample. Never simulate input or retry.
    initial = sample(target)
    last = (c.c_uint32 * 2)()
    last[0] = c.sizeof(last)
    if (initial["foreground"] != target and initial["shown"] and not initial["minimized"]
            and initial["cloaked"] == 0 and u.GetLastInputInfo(c.byref(last))
            and (c.windll.kernel32.GetTickCount() - last[1]) & 0xFFFFFFFF >= 10_000
            and pid(target) == owner):
        initial["activation"] = bool(u.SetForegroundWindow(w.HWND(target)))
    print(json.dumps({"admission": initial}), flush=True)
    start = time.monotonic()
    while time.monotonic() - start < 240:
        print(json.dumps(sample(target), separators=(",", ":")), flush=True)
        time.sleep(0.20)
