"""Native window around the local API; child processes share a kill-on-exit job."""
from __future__ import annotations

import ctypes
import json
import os
import socket
import sys
import threading
import time
from ctypes import wintypes
from pathlib import Path

_job_handle = None


def _contain_children():
    global _job_handle
    if os.name != "nt" or _job_handle:
        return

    class Basic(ctypes.Structure):
        _fields_ = [("ProcessTime", ctypes.c_longlong), ("JobTime", ctypes.c_longlong),
                    ("LimitFlags", wintypes.DWORD), ("MinWorkingSet", ctypes.c_size_t),
                    ("MaxWorkingSet", ctypes.c_size_t), ("ActiveProcesses", wintypes.DWORD),
                    ("Affinity", ctypes.c_size_t), ("Priority", wintypes.DWORD), ("Scheduling", wintypes.DWORD)]

    class IO(ctypes.Structure):
        _fields_ = [(name, ctypes.c_ulonglong) for name in
                    ("ReadOps", "WriteOps", "OtherOps", "ReadBytes", "WriteBytes", "OtherBytes")]

    class Extended(ctypes.Structure):
        _fields_ = [("Basic", Basic), ("IO", IO), ("ProcessMemory", ctypes.c_size_t),
                    ("JobMemory", ctypes.c_size_t), ("PeakProcessMemory", ctypes.c_size_t),
                    ("PeakJobMemory", ctypes.c_size_t)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel.CreateJobObjectW(None, None)
    if not handle:
        print(f"warning: child process containment unavailable: {ctypes.WinError(ctypes.get_last_error())}", file=sys.stderr)
        return
    limits = Extended()
    limits.Basic.LimitFlags = 0x2000 | 0x800  # KILL_ON_JOB_CLOSE | BREAKAWAY_OK (Explorer only)
    if not kernel.SetInformationJobObject(handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)) or not kernel.AssignProcessToJobObject(handle, kernel.GetCurrentProcess()):
        error = ctypes.WinError(ctypes.get_last_error())
        kernel.CloseHandle(handle)
        print(f"warning: child process containment unavailable: {error}", file=sys.stderr)
        return
    # Keep handle until process exit: closing it sooner would also kill this process.
    _job_handle = handle


_chrome_refs = []
_WEBVIEW2_GUID = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
_WEBVIEW2_URL = "https://go.microsoft.com/fwlink/p/?LinkId=2124703"


def has_webview2_runtime() -> bool:
    """Return True when Microsoft Edge WebView2 Runtime is available on Windows 10/11."""
    if os.name != "nt":
        return True
    env_dir = (os.environ.get("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER") or "").strip()
    if env_dir and Path(env_dir).is_dir():
        return True
    try:
        import winreg
    except ImportError:
        return True
    locations = (
        (winreg.HKEY_LOCAL_MACHINE, rf"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_GUID}"),
        (winreg.HKEY_CURRENT_USER, rf"Software\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_GUID}"),
        (winreg.HKEY_LOCAL_MACHINE, rf"SOFTWARE\Microsoft\EdgeUpdate\Clients\{_WEBVIEW2_GUID}"),
    )
    for hive, subkey in locations:
        try:
            with winreg.OpenKey(hive, subkey) as key:
                ver, _ = winreg.QueryValueEx(key, "pv")
                if isinstance(ver, str) and ver.strip() and ver.strip() != "0.0.0.0":
                    return True
        except OSError:
            continue
    return False


def _ensure_webview2() -> bool:
    if has_webview2_runtime():
        return True
    msg = (
        "Cliepp membutuhkan Microsoft Edge WebView2 Runtime untuk berjalan di Windows 10/11.\n\n"
        "Komponen ini belum terdeteksi di perangkat Anda. Buka halaman unduhan resmi Microsoft WebView2 sekarang?"
    )
    print(f"error: Microsoft Edge WebView2 Runtime missing ({_WEBVIEW2_URL})", file=sys.stderr)
    try:
        ans = ctypes.WinDLL("user32", use_last_error=True).MessageBoxW(
            None, msg, "Cliepp — WebView2 Runtime Diperlukan", 0x00000034,  # MB_YESNO | MB_ICONWARNING
        )
        if ans == 6:  # IDYES
            import webbrowser
            webbrowser.open(_WEBVIEW2_URL)
    except Exception:
        pass
    return False


def _chrome(window):
    """Drop the native title bar; the web top bar acts as caption. Drag, snap and resize stay native (Win32 messages)."""
    if os.name != "nt":
        return
    user = ctypes.WinDLL("user32", use_last_error=True)
    proc_t = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)
    user.SetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_void_p]
    user.SetWindowLongPtrW.restype = ctypes.c_void_p
    user.CallWindowProcW.argtypes = [ctypes.c_void_p, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user.CallWindowProcW.restype = ctypes.c_ssize_t
    user.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    hwnd = wintypes.HWND(window.native.Handle.ToInt64())
    old = []

    def proc(h, msg, wp, lp):
        if msg == 0x83 and wp:  # WM_NCCALCSIZE: client area = whole window
            if user.IsZoomed(h):  # maximized windows overhang the screen by the frame width
                if hasattr(user, "GetDpiForWindow") and hasattr(user, "GetSystemMetricsForDpi"):
                    dpi = user.GetDpiForWindow(h)
                    f = user.GetSystemMetricsForDpi(32, dpi) + user.GetSystemMetricsForDpi(92, dpi)
                else:
                    f = user.GetSystemMetrics(32) + 4
                r = ctypes.cast(lp, ctypes.POINTER(wintypes.RECT)).contents
                r.left += f; r.top += f; r.right -= f; r.bottom -= f
            return 0
        return user.CallWindowProcW(old[0], h, msg, wp, lp)

    callback = proc_t(proc)
    _chrome_refs.append(callback)  # must outlive the window
    old.append(user.SetWindowLongPtrW(hwnd, -4, ctypes.cast(callback, ctypes.c_void_p)))
    user.SetWindowPos(hwnd, None, 0, 0, 0, 0, 0x37)  # FRAMECHANGED | NOMOVE | NOSIZE | NOZORDER | NOACTIVATE

    from System import Action

    def nc_down(hit):  # on the GUI thread: hand the press to Windows' own move/size loop
        def run():
            user.ReleaseCapture()
            user.SendMessageW(hwnd, 0xA1, hit, 0)  # WM_NCLBUTTONDOWN
        window.native.BeginInvoke(Action(run))

    def win(action, edge=0):
        if action == "state":
            return bool(user.IsZoomed(hwnd))
        if action == "drag":
            nc_down(2)  # HTCAPTION
        elif action == "resize" and 10 <= int(edge) <= 17:  # HTLEFT..HTBOTTOMRIGHT
            nc_down(int(edge))
        elif action in ("min", "max", "close"):
            cmd = {"min": 0xF020, "max": 0xF120 if user.IsZoomed(hwnd) else 0xF030, "close": 0xF060}[action]
            user.PostMessageW(hwnd, 0x112, cmd, 0)  # WM_SYSCOMMAND
        return None

    return win


def _show_fatal(title: str, detail: str) -> None:
    try:
        from .config import APP_DIR
        APP_DIR.mkdir(parents=True, exist_ok=True)
        (APP_DIR / "crash.log").write_text(detail, encoding="utf-8")
    except Exception:
        pass
    if os.name == "nt":
        try:
            ctypes.WinDLL("user32", use_last_error=True).MessageBoxW(None, detail[:1200], title, 0x00000010)
        except Exception:
            pass


def main() -> int:
    if not _ensure_webview2():
        return 1
    _contain_children()
    try:
        return _run_desktop()
    except Exception as error:
        import traceback
        tb = traceback.format_exc()
        hint = ""
        if "0x80131515" in tb or "Python.Runtime" in tb:
            hint = "\n\nTips: Ekstrak ulang Cliepp-Portable-win64.zip ke folder lokal (mis. D:\\Cliepp-Portable), atau klik kanan file ZIP -> Properties -> centang Unblock sebelum ekstrak."
        _show_fatal("Cliepp gagal dibuka", f"Terjadi error saat memulai Cliepp:{hint}\n\n{error}\n\nDetail tersimpan di folder data\\crash.log")
        print(f"error: {error}", file=sys.stderr)
        return 1


def _run_desktop() -> int:
    os.environ["PYWEBVIEW_GUI"] = "edgechromium"
    import uvicorn
    import webview
    from webview.dom import DOMEventHandler, _dnd_state
    from . import __version__, web
    from .config import APP_DIR

    webview.settings["OPEN_DEVTOOLS_IN_DEBUG"] = False
    # Retain bound socket: avoids a free-port race before uvicorn starts.
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    port = sock.getsockname()[1]
    url = f"http://127.0.0.1:{port}/?v={__version__}"
    APP_DIR.mkdir(parents=True, exist_ok=True)
    port_file = APP_DIR / "desktop.json"
    port_file.write_text(json.dumps({"pid": os.getpid(), "port": port, "url": url}), encoding="utf-8")
    print(f"clipx desktop on {url}", flush=True)
    server = uvicorn.Server(uvicorn.Config(web.app, host="127.0.0.1", port=port, log_level="warning", log_config=None))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, name="clipx-http", daemon=True)
    thread.start()
    window = None
    body = None
    closing = threading.Event()

    def dropped(event):
        if closing.is_set():
            return
        files = [{"name": f["name"], "pywebviewFullPath": f["pywebviewFullPath"]}
                 for f in event.get("dataTransfer", {}).get("files", []) if f.get("pywebviewFullPath")]
        if files:
            window.run_js(f"window.dispatchEvent(new CustomEvent('clipx-drop', {{detail: {json.dumps({'files': files})}}}))")
        _dnd_state["paths"].clear()

    def loaded():
        nonlocal body
        if not closing.is_set():
            if body is not None:
                try:
                    body.off("drop", dropped)
                except KeyError:
                    # pywebview clears its element registry before loaded handlers run.
                    _dnd_state["num_listeners"] = max(0, _dnd_state["num_listeners"] - 1)
            body = window.dom.body
            body.on("drop", DOMEventHandler(dropped, prevent_default=True))

    def cleanup_drop():
        closing.set()

    def closed():
        web.cancel_all_jobs()
        server.should_exit = True

    try:
        deadline = time.monotonic() + 30
        while not server.started:
            if not thread.is_alive() or time.monotonic() > deadline:
                raise RuntimeError("local server failed to start")
            time.sleep(.05)
        window = webview.create_window("Cliepp", url, width=1280, height=820, min_size=(720, 600), maximized=True)

        last_sound_dir = None

        def dialog(kind):
            nonlocal last_sound_dir
            filters = ("Cookies (*.txt)",) if kind == "cookies" else ("Video (*.mp4;*.mkv;*.mov;*.webm;*.avi;*.m4v)", "All files (*.*)")
            if kind == "image":
                filters = ("Image (*.png;*.jpg;*.jpeg;*.webp)",)
            if kind == "srt":
                filters = ("Subtitles (*.srt)",)
            if kind == "sfx":
                filters = ("Sound (*.wav;*.mp3;*.m4a;*.aac;*.ogg;*.flac;*.mp4;*.mov;*.mkv;*.webm)", "All files (*.*)")
            if kind == "outro":
                filters = ("Outro (*.mp4;*.mkv;*.mov;*.webm;*.avi;*.m4v;*.png;*.jpg;*.jpeg;*.webp)",)
            directory = {}
            if kind == "sfx":
                default = Path(r"D:\.klipper_project\asset\SFX")
                start_dir = last_sound_dir or (default if default.is_dir() else None)
                if start_dir:
                    directory["directory"] = str(start_dir)
            paths = window.create_file_dialog(webview.FileDialog.FOLDER if kind == "folder" else webview.FileDialog.OPEN,
                                             allow_multiple=False, file_types=filters, **directory)
            if paths and kind == "sfx":
                last_sound_dir = Path(paths[0]).parent
            return str(paths[0]) if paths else None

        web.open_dialog = dialog
        chrome = {}

        def win(action, edge=0):
            return chrome["fn"](action, edge) if "fn" in chrome else None

        def shown():
            def setup():
                try:
                    chrome["fn"] = _chrome(window)
                except Exception as error:  # keep the native title bar if subclassing fails
                    print(f"warning: custom title bar unavailable: {error}", file=sys.stderr)
            from System import Action
            window.native.Invoke(Action(setup))  # subclass on the window's own thread

        window.expose(win)
        window.events.shown += shown
        window.events.loaded += loaded
        window.events.closing += cleanup_drop
        window.events.closed += closed
        webview.start(gui="edgechromium", debug=False)
    finally:
        closing.set()
        web.open_dialog = None
        web.cancel_all_jobs()
        server.should_exit = True
        thread.join(timeout=5)
        sock.close()
        if window is not None:
            window.events.loaded -= loaded
            window.events.closing -= cleanup_drop
            window.events.closed -= closed
        body = None
        port_file.unlink(missing_ok=True)
    return 0
