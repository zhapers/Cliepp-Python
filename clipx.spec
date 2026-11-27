# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path
from PyInstaller.utils.hooks import collect_all
from clipx.config import ffmpeg, ffprobe
from clipx.face import MODEL_PATH

root = Path(SPECPATH)
datas = [(str(root / "clipx" / "static"), "clipx/static"),
         (str(root / "clipx" / "hooks.json"), "clipx"),
         (str(root / "build" / "models" / MODEL_PATH.name), "models")]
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
             hiddenimports=hiddenimports, hookspath=[], hooksconfig={}, runtime_hooks=[],
             excludes=[], noarchive=False)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="Cliepp", icon=str(root / "clipx" / "static" / "cliepp.ico"), debug=False,
          bootloader_ignore_signals=False, strip=False, upx=False, console=False)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name="Cliepp")
