# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path
from PyInstaller.utils.hooks import collect_all
from clipx.config import ffmpeg, ffprobe
from clipx.face import MODEL_PATH

root = Path(SPECPATH)
datas = [(str(root / "clipx" / "static"), "clipx/static"),
         (str(root / "clipx" / "hooks.json"), "clipx"),
         (str(root / "build" / "models" / MODEL_PATH.name), "models")]
shared_ffmpeg = root / "build" / "ffmpeg-shared" / "bin"
if (shared_ffmpeg / "ffmpeg.exe").is_file() and (shared_ffmpeg / "ffprobe.exe").is_file():
    binaries = (
        [(str(shared_ffmpeg / "ffmpeg.exe"), "ffmpeg"), (str(shared_ffmpeg / "ffprobe.exe"), "ffmpeg")]
        + [(str(dll), "ffmpeg") for dll in sorted(shared_ffmpeg.glob("*.dll"))]
    )
else:
    binaries = [(str(Path(ffmpeg())), "ffmpeg"), (str(Path(ffprobe())), "ffmpeg")]
hiddenimports = []
for package in ("mediapipe", "faster_whisper", "ctranslate2", "tokenizers", "onnxruntime", "webview"):
    data, binary, hidden = collect_all(package)
    datas += data
    binaries += binary
    hiddenimports += hidden

# Absolute import needed: package __main__.py uses a relative CLI import.
launcher = Path(workpath) / "clipx-launcher.py"
launcher.parent.mkdir(parents=True, exist_ok=True)
launcher.write_text("from clipx.cli import main\nraise SystemExit(main())\n", encoding="utf-8")
a = Analysis([str(launcher)], pathex=[str(root)], binaries=binaries, datas=datas,
             hiddenimports=hiddenimports, hookspath=[], hooksconfig={},
             runtime_hooks=[str(root / "clipx" / "rthook_trim.py")],
             excludes=["cv2", "matplotlib", "mpl_toolkits", "tkinter", "_tkinter", "tcl", "tk",
                       "PIL.ImageTk", "fontTools", "kiwisolver", "contourpy", "cycler", "scipy",
                       "pytest", "IPython", "jupyter"],
             noarchive=False)
ffmpeg_dll_names = {p.name.lower() for p in shared_ffmpeg.glob("*.dll")} if shared_ffmpeg.is_dir() else set()
if ffmpeg_dll_names:
    a.binaries = [
        entry for entry in a.binaries
        if not (Path(entry[0]).parent == Path(".") and Path(entry[0]).name.lower() in ffmpeg_dll_names)
    ]
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="Cliepp", icon=str(root / "clipx" / "static" / "cliepp.ico"), debug=False,
          bootloader_ignore_signals=False, strip=False, upx=False, console=False)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name="Cliepp")
