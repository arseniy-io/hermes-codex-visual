"""Run a functional test on a private Windows desktop inside our existing Job.

A disposable Python process owns the desktop. Its only inheritable handles
are the standard streams from release_queue_live_job. Before starting the
fixture a second interpreter checks its actual desktop. Never switch desktops
or retry a failed setup on the user's screen.
"""
import ctypes
from ctypes import wintypes as w
import os
from pathlib import Path
import subprocess
import sys
import uuid


def _api(fn, result, *args):
    fn.restype = result
    fn.argtypes = args
    return fn


def _user():
    u = ctypes.WinDLL("user32", use_last_error=True)
    _api(u.CreateDesktopW, w.HANDLE, w.LPCWSTR, w.LPCWSTR, w.LPVOID, w.DWORD, w.DWORD, w.LPVOID)
    _api(u.CloseDesktop, w.BOOL, w.HANDLE)
    _api(u.GetThreadDesktop, w.HANDLE, w.DWORD)
    _api(u.SetThreadDesktop, w.BOOL, w.HANDLE)
    _api(u.OpenInputDesktop, w.HANDLE, w.DWORD, w.BOOL, w.DWORD)
    _api(u.GetUserObjectInformationW, w.BOOL, w.HANDLE, ctypes.c_int, w.LPVOID, w.DWORD, w.LPVOID)
    return u


def _check(value):
    if not value:
        raise ctypes.WinError(ctypes.get_last_error())
    return value


def _name(u, handle):
    s = ctypes.create_unicode_buffer(256)
    _check(u.GetUserObjectInformationW(handle, 2, s, ctypes.sizeof(s), None))
    return s.value


def _current(u):
    return _check(u.GetThreadDesktop(ctypes.windll.kernel32.GetCurrentThreadId()))


def _input(u):
    desktop = _check(u.OpenInputDesktop(0, False, 1))  # DESKTOP_READOBJECTS
    try:
        return _name(u, desktop)
    finally:
        _check(u.CloseDesktop(desktop))


def _verify(expected):
    u = _user()
    if not expected.startswith("hcv-check-") or _name(u, _current(u)) != expected or _input(u) == expected:
        raise RuntimeError("Functional check did not start on its own desktop")


class _Startup(ctypes.Structure):
    _fields_ = [("cb", w.DWORD), ("reserved", w.LPWSTR), ("desktop", w.LPWSTR),
                ("title", w.LPWSTR), ("geometry", w.DWORD * 7), ("flags", w.DWORD),
                ("show", w.WORD), ("reservedSize", w.WORD), ("reservedData", w.LPBYTE),
                ("stdin", w.HANDLE), ("stdout", w.HANDLE), ("stderr", w.HANDLE)]


class _Process(ctypes.Structure):
    _fields_ = [("process", w.HANDLE), ("thread", w.HANDLE), ("pid", w.DWORD), ("tid", w.DWORD)]


def _spawn(argv):
    # This process is already in a kill-on-close Job. STARTUPINFO.lpDesktop
    # isn't exposed by subprocess.Popen on the project's Windows Python.
    import msvcrt
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    create = _api(k.CreateProcessW, w.BOOL, w.LPCWSTR, w.LPWSTR, w.LPVOID, w.LPVOID, w.BOOL,
                  w.DWORD, w.LPVOID, w.LPCWSTR, ctypes.POINTER(_Startup), ctypes.POINTER(_Process))
    wait = _api(k.WaitForSingleObject, w.DWORD, w.HANDLE, w.DWORD)
    status = _api(k.GetExitCodeProcess, w.BOOL, w.HANDLE, ctypes.POINTER(w.DWORD))
    close = _api(k.CloseHandle, w.BOOL, w.HANDLE)
    u = _user()
    original = _current(u)
    name = "hcv-check-" + uuid.uuid4().hex
    desktop = _check(u.CreateDesktopW(name, None, None, 0, 0x000F01FF, None))
    try:
        if _current(u) != original:
            _check(u.SetThreadDesktop(original))
        if _input(u) == name:
            raise RuntimeError("Private desktop unexpectedly active")
        start, child = _Startup(), _Process()
        start.cb, start.desktop, start.flags = ctypes.sizeof(start), name, 0x100
        std = [msvcrt.get_osfhandle(i) for i in range(3)]
        start.stdin, start.stdout, start.stderr = std
        args = [sys.executable, "-I", "-B", __file__, "--inside", name, *argv]
        line = ctypes.create_unicode_buffer(subprocess.list2cmdline(args))
        for handle in std:
            os.set_handle_inheritable(handle, True)
        _check(create(sys.executable, line, None, None, True, subprocess.CREATE_NO_WINDOW,
                      None, None, ctypes.byref(start), ctypes.byref(child)))
        try:
            if wait(child.process, 0xFFFFFFFF) != 0:
                raise ctypes.WinError(ctypes.get_last_error())
            code = w.DWORD()
            _check(status(child.process, ctypes.byref(code)))
            return code.value
        finally:
            close(child.thread)
            close(child.process)
    finally:
        _check(u.CloseDesktop(desktop))


def run(args, cwd, env, timeout=600):
    """Keep the deadline, stdout, stderr, exit code and process-tree cleanup."""
    import release_queue_live_job
    cmd = [sys.executable, "-I", "-B", str(Path(__file__).absolute()), "--spawn", *args]
    return release_queue_live_job.run(cmd, cwd=cwd, env=env, startupinfo=None, timeout=timeout)


def _local(args):
    # Called by verification/run-local.ps1 when launched directly, outside the
    # queue. Use the same job and the same reviewed script for both routes.
    root = Path(__file__).resolve().parents[1]
    if root != Path.cwd() or not args or Path(args[0]).name.lower() != 'pwsh.exe':
        raise ValueError('Run the functional check from the plugin project root')
    sys.path.insert(0, str(root / "scripts"))
    cmd = [args[0], '-NoProfile', '-File', 'verification/run-local.ps1', *args[1:]]
    result = run(cmd, root, dict(os.environ))
    sys.stdout.buffer.write(result.stdout.encode('utf-8'))
    sys.stderr.buffer.write(result.stderr.encode('utf-8'))
    return result.returncode


if __name__ == "__main__":
    if sys.argv[1] == "--local":
        sys.exit(_local(sys.argv[2:]))
    if sys.argv[1] == "--verify":
        _verify(sys.argv[2])
        sys.exit(0)
    if sys.argv[1] == "--spawn":
        sys.exit(_spawn(sys.argv[2:]))
    if sys.argv[1] != "--inside":
        sys.exit("Internal functional check runner")
    private = sys.argv[2]
    _verify(private)
    print("HCV_PRIVATE_DESKTOP", private, flush=True)
    result = subprocess.run(sys.argv[3:], env=dict(os.environ, HCV_FUNCTIONAL_DESKTOP=private),
                            stdin=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
    _verify(private)
    sys.exit(result.returncode)
