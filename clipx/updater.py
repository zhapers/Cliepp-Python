"""In-app GitHub Release updater for portable and desktop builds."""

from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
import urllib.error
import urllib.request
import zipfile

from . import __version__
from . import storage
from .config import APP_DIR
from .media import CREATE_NO_WINDOW, Cancelled
from . import project

_DEFAULT_APP_DIR = APP_DIR

DEFAULT_REPO = os.environ.get("CLIPX_GITHUB_REPO", "zhapers/Cliepp")
REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_LEGACY_DEFAULT_REPOS = {"zhapers/Cliepp-Python"}
PREFS_FILE = "updater.json"
STAGED_FILE = "staged.json"
RUNTIME_HASH_FILE = "runtime-hash.txt"
MANIFEST_ASSET = "update-manifest.json"
APPLY_LOG_FILE = "apply.log"
APPLY_ERROR_FILE = "apply-error.txt"
_LOCK = threading.Lock()
_LAST_CHECK: dict = {}


def _prefs_path() -> Path:
    return APP_DIR / PREFS_FILE


def _updates_dir() -> Path:
    if APP_DIR != _DEFAULT_APP_DIR:
        return APP_DIR / "updates"
    return storage.temp_subdir("updates")


def _staged_path() -> Path:
    return _updates_dir() / STAGED_FILE


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def is_portable() -> bool:
    return is_frozen() and (Path(sys.executable).resolve().parent / "portable.txt").is_file()


def parse_version(tag: str) -> tuple[int, ...]:
    cleaned = re.sub(r"^v", "", str(tag or "").strip(), flags=re.I).split("-", 1)[0].split("+", 1)[0]
    parts = [int(p) for p in re.findall(r"\d+", cleaned)[:4]]
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts)


def is_newer(remote_tag: str, current: str = __version__) -> bool:
    return parse_version(remote_tag) > parse_version(current)


def _raw_prefs() -> dict:
    path = _prefs_path()
    base = {
        "auto_update": False,
        "check_on_startup": True,
        "repo": DEFAULT_REPO,
        "token": "",
        "last_checked": "",
        "skipped_version": "",
    }
    if path.is_file():
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                base.update({k: saved[k] for k in base if k in saved})
        except (OSError, ValueError):
            pass
    if not REPO_RE.fullmatch(str(base.get("repo") or "")):
        base["repo"] = DEFAULT_REPO
    base["auto_update"] = bool(base.get("auto_update"))
    base["check_on_startup"] = bool(base.get("check_on_startup", True))
    base["token"] = str(base.get("token") or "").strip()
    if base["repo"] in _LEGACY_DEFAULT_REPOS and not base["token"]:
        base["repo"] = DEFAULT_REPO
    return base


def _public_prefs(raw: dict) -> dict:
    tok = raw.get("token") or ""
    return {
        "auto_update": bool(raw.get("auto_update")),
        "check_on_startup": bool(raw.get("check_on_startup", True)),
        "repo": raw.get("repo") or DEFAULT_REPO,
        "has_token": bool(tok),
        "token_hint": tok[-4:] if len(tok) >= 8 else "",
        "last_checked": raw.get("last_checked") or "",
        "skipped_version": raw.get("skipped_version") or "",
    }


def save_prefs(patch: dict) -> dict:
    with _LOCK:
        cur = _raw_prefs()
        if "auto_update" in patch and patch["auto_update"] is not None:
            cur["auto_update"] = bool(patch["auto_update"])
        if "check_on_startup" in patch and patch["check_on_startup"] is not None:
            cur["check_on_startup"] = bool(patch["check_on_startup"])
        if "repo" in patch and patch["repo"] is not None:
            repo = str(patch["repo"]).strip()
            if repo and not REPO_RE.fullmatch(repo):
                raise ValueError("Format repo harus owner/repo")
            cur["repo"] = repo or DEFAULT_REPO
        if "token" in patch and patch["token"] is not None:
            cur["token"] = str(patch["token"]).strip()
        if "skipped_version" in patch and patch["skipped_version"] is not None:
            cur["skipped_version"] = str(patch["skipped_version"]).strip()[:40]
        if "last_checked" in patch and patch["last_checked"] is not None:
            cur["last_checked"] = str(patch["last_checked"])
        project._write_json(_prefs_path(), cur)
        return _public_prefs(cur)


def _effective_token(explicit: str | None = None) -> str:
    if explicit is not None and explicit.strip():
        return explicit.strip()
    saved = _raw_prefs().get("token") or ""
    if saved:
        return saved
    for key in ("CLIPX_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"):
        val = (os.environ.get(key) or "").strip()
        if val:
            return val
    return ""


def _apply_log_path() -> Path:
    return _updates_dir() / APPLY_LOG_FILE


def _apply_error_path() -> Path:
    return _updates_dir() / APPLY_ERROR_FILE


def _read_apply_error() -> str:
    path = _apply_error_path()
    if not path.is_file():
        return ""
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()[:400]
    except OSError:
        return ""


def _read_staged() -> dict | None:
    path = _staged_path()
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        src = Path(data.get("source_dir") or "")
        if data.get("version") and (src / "Cliepp.exe").is_file() and (src / "_internal").is_dir() and is_newer(data["version"]):
            return data
    except (OSError, ValueError):
        pass
    return None


def _gh_get_json(url: str, token: str = "", timeout: int = 8) -> dict | list:
    headers = {"Accept": "application/vnd.github+json", "User-Agent": f"Cliepp/{__version__}"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def _local_runtime_hash() -> str:
    if not is_frozen():
        return ""
    path = Path(sys.executable).resolve().parent / RUNTIME_HASH_FILE
    if not path.is_file():
        return ""
    try:
        return path.read_text(encoding="utf-8", errors="ignore").strip().lower()
    except OSError:
        return ""


def _fetch_release_manifest(release: dict, token: str = "", timeout: int = 8) -> dict | None:
    assets = [a for a in (release.get("assets") or []) if isinstance(a, dict) and str(a.get("name") or "").lower() == MANIFEST_ASSET]
    if not assets:
        return None
    chosen = assets[0]
    url = (chosen.get("url") if token and chosen.get("url") else chosen.get("browser_download_url")) or ""
    if not url:
        return None
    headers = {"User-Agent": f"Cliepp/{__version__}", "Accept": "application/octet-stream"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        req = urllib.request.Request(url, headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _pick_zip_asset(
    release: dict,
    use_api_asset: bool,
    *,
    prefer_patch: bool = False,
    manifest: dict | None = None,
) -> tuple[dict | None, str]:
    assets = [a for a in (release.get("assets") or []) if isinstance(a, dict) and str(a.get("name") or "").lower().endswith(".zip")]
    if not assets:
        return None, "full"

    def _info(chosen: dict) -> dict:
        url = (chosen.get("url") if use_api_asset and chosen.get("url") else chosen.get("browser_download_url")) or ""
        return {
            "name": str(chosen.get("name") or ""),
            "url": url,
            "size": int(chosen.get("size") or 0),
        }

    if prefer_patch:
        target_name = str((manifest or {}).get("update_asset") or "").strip().lower()
        chosen = None
        if target_name:
            chosen = next((a for a in assets if str(a.get("name") or "").lower() == target_name), None)
        if chosen is None:
            chosen = next((a for a in assets if "update" in str(a.get("name") or "").lower()), None)
        if chosen is not None:
            return _info(chosen), "patch"

    full_name = str((manifest or {}).get("full_asset") or "").strip().lower()
    if full_name:
        exact = next((a for a in assets if str(a.get("name") or "").lower() == full_name), None)
        if exact is not None:
            return _info(exact), "full"
    assets.sort(key=lambda a: (
        "update" in str(a.get("name", "")).lower(),
        "portable" not in str(a.get("name", "")).lower(),
        str(a.get("name", "")).lower(),
    ))
    return _info(assets[0]), "full"


def status() -> dict:
    prefs = _public_prefs(_raw_prefs())
    staged = _read_staged()
    with _LOCK:
        cached = dict(_LAST_CHECK)
    return {
        **cached,
        "current_version": __version__,
        "frozen": is_frozen(),
        "portable": is_portable(),
        "prefs": prefs,
        "staged": bool(staged),
        "staged_version": staged["version"] if staged else "",
        "last_apply_error": _read_apply_error(),
    }


def check_update(repo: str | None = None, token: str | None = None, timeout: int = 8) -> dict:
    raw = _raw_prefs()
    target_repo = (repo or raw["repo"] or DEFAULT_REPO).strip()
    if not REPO_RE.fullmatch(target_repo):
        raise ValueError("Format repo harus owner/repo")
    tok = _effective_token(token)
    staged = _read_staged()
    now_iso = datetime.now(timezone.utc).isoformat()
    base = {
        "current_version": __version__,
        "latest_version": __version__,
        "available": False,
        "staged": bool(staged),
        "staged_version": staged["version"] if staged else "",
        "last_apply_error": _read_apply_error(),
        "release_name": "",
        "release_notes": "",
        "published_at": "",
        "asset_name": "",
        "asset_url": "",
        "asset_size": 0,
        "update_kind": "full",
        "html_url": f"https://github.com/{target_repo}/releases",
        "repo": target_repo,
        "frozen": is_frozen(),
        "portable": is_portable(),
        "error": "",
    }
    try:
        try:
            release = _gh_get_json(f"https://api.github.com/repos/{target_repo}/releases/latest", tok, timeout=timeout)
        except urllib.error.HTTPError as err:
            if err.code != 404:
                raise
            items = _gh_get_json(f"https://api.github.com/repos/{target_repo}/releases?per_page=5", tok, timeout=timeout)
            release = next((r for r in (items if isinstance(items, list) else []) if isinstance(r, dict) and not r.get("draft")), None)
            if release is None:
                save_prefs({"last_checked": now_iso})
                with _LOCK:
                    _LAST_CHECK.clear()
                    _LAST_CHECK.update({k: v for k, v in base.items() if k not in {"current_version", "frozen", "portable"}})
                return {**base, "prefs": _public_prefs(_raw_prefs())}
        tag = str(release.get("tag_name") or "").strip()
        latest = re.sub(r"^v", "", tag, flags=re.I) or __version__
        available = bool(tag and is_newer(latest, __version__))
        local_hash = _local_runtime_hash() if available else ""
        manifest = _fetch_release_manifest(release, tok, timeout=timeout) if local_hash else None
        prefer_patch = bool(manifest and local_hash and str(manifest.get("runtime_hash") or "").strip().lower() == local_hash)
        asset, update_kind = _pick_zip_asset(release, bool(tok), prefer_patch=prefer_patch, manifest=manifest)
        base.update({
            "latest_version": latest,
            "available": available,
            "release_name": str(release.get("name") or tag or latest)[:160],
            "release_notes": str(release.get("body") or "")[:4000],
            "published_at": str(release.get("published_at") or ""),
            "asset_name": asset["name"] if asset else "",
            "asset_url": asset["url"] if asset else "",
            "asset_size": asset["size"] if asset else 0,
            "update_kind": update_kind,
            "html_url": str(release.get("html_url") or base["html_url"]),
        })
        save_prefs({"last_checked": now_iso})
    except urllib.error.HTTPError as err:
        if err.code in {401, 403, 404}:
            base["error"] = "Repo tidak ditemukan atau butuh GitHub token untuk akses repo private."
        else:
            base["error"] = f"GitHub API error ({err.code})"
    except (OSError, urllib.error.URLError, ValueError) as err:
        base["error"] = f"Gagal memeriksa pembaruan: {err}"

    with _LOCK:
        _LAST_CHECK.clear()
        _LAST_CHECK.update({k: v for k, v in base.items() if k not in {"current_version", "frozen", "portable", "asset_url"}})
    return {**base, "prefs": _public_prefs(_raw_prefs())}


def download_update(on_event=None, cancel=None) -> dict:
    emit = on_event or (lambda event: None)
    emit({"stage": "update", "message": "memeriksa rilis terbaru", "progress": 0.03})
    info = check_update()
    if info.get("error"):
        raise RuntimeError(info["error"])
    if not info.get("available"):
        emit({"stage": "done", "message": "Aplikasi sudah versi terbaru.", "progress": 1.0})
        return {"updated": False, "version": info["current_version"], "staged": False}
    if not info.get("asset_url"):
        raise RuntimeError("Rilis tidak menyertakan file portable (.zip).")

    version = info["latest_version"]
    existing = _read_staged()
    if existing and existing.get("version") == version:
        emit({"stage": "done", "message": f"Pembaruan v{version} sudah siap dipasang.", "progress": 1.0})
        return {"updated": True, "version": version, "staged": True}

    updates_dir = _updates_dir()
    updates_dir.mkdir(parents=True, exist_ok=True)
    _apply_error_path().unlink(missing_ok=True)
    zip_part = updates_dir / f"Cliepp-{version}.zip.part"
    zip_path = updates_dir / f"Cliepp-{version}.zip"
    stage_dir = updates_dir / f"stage-{version}"
    tok = _effective_token()
    headers = {"User-Agent": f"Cliepp/{__version__}", "Accept": "application/octet-stream"}
    if tok:
        headers["Authorization"] = f"Bearer {tok}"

    emit({"stage": "update", "message": f"mengunduh v{version}", "progress": 0.08})
    try:
        req = urllib.request.Request(info["asset_url"], headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=60) as resp, zip_part.open("wb") as out:
            total = int(resp.headers.get("Content-Length") or info.get("asset_size") or 0)
            read = 0
            while True:
                if cancel is not None and cancel.is_set():
                    raise Cancelled("unduhan pembaruan dibatalkan")
                chunk = resp.read(131072)
                if not chunk:
                    break
                out.write(chunk)
                read += len(chunk)
                if total > 0:
                    emit({"stage": "update", "message": f"mengunduh v{version} ({read // (1024 * 1024)}/{max(1, total // (1024 * 1024))} MB)",
                          "progress": 0.08 + 0.72 * min(1.0, read / total)})
        os.replace(zip_part, zip_path)
    finally:
        zip_part.unlink(missing_ok=True)

    emit({"stage": "update", "message": f"menyiapkan v{version}", "progress": 0.85})
    if stage_dir.exists():
        shutil.rmtree(stage_dir, ignore_errors=True)
    stage_dir.mkdir(parents=True, exist_ok=True)
    resolved_stage = stage_dir.resolve()
    try:
        with zipfile.ZipFile(zip_path) as zf:
            members = zf.infolist()
            for idx, member in enumerate(members):
                if cancel is not None and cancel.is_set():
                    raise Cancelled("ekstraksi dibatalkan")
                target = (resolved_stage / member.filename).resolve()
                if not target.is_relative_to(resolved_stage):
                    raise RuntimeError("Arsip pembaruan tidak valid (jalur keluar folder).")
                zf.extract(member, resolved_stage)
                if idx % 20 == 0 and members:
                    emit({"stage": "update", "message": f"mengekstrak v{version}", "progress": 0.85 + 0.12 * (idx / len(members))})
    finally:
        zip_path.unlink(missing_ok=True)

    exe_match = next((p.parent for p in resolved_stage.rglob("Cliepp.exe") if p.is_file()), None)
    if exe_match is None or not (exe_match / "_internal").is_dir():
        shutil.rmtree(stage_dir, ignore_errors=True)
        raise RuntimeError("Cliepp.exe atau folder _internal tidak ditemukan di arsip pembaruan.")

    project._write_json(_staged_path(), {
        "version": version,
        "update_kind": info.get("update_kind", "full"),
        "source_dir": str(exe_match.resolve()),
        "stage_dir": str(resolved_stage),
        "staged_at": datetime.now(timezone.utc).isoformat(),
    })
    with _LOCK:
        _LAST_CHECK.update({"staged": True, "staged_version": version, "last_apply_error": ""})
    emit({"stage": "done", "message": f"Pembaruan v{version} siap dipasang.", "progress": 1.0})
    return {"updated": True, "version": version, "staged": True}


def apply_staged_update(*, relaunch: bool = True) -> dict:
    staged = _read_staged()
    if not staged:
        raise ValueError("Tidak ada pembaruan siap pasang.")
    source_dir = Path(staged["source_dir"])
    src_internal = source_dir / "_internal"
    if not (source_dir / "Cliepp.exe").is_file() or not src_internal.is_dir():
        raise RuntimeError("Folder staging pembaruan tidak lengkap.")
    if not is_frozen() or sys.platform != "win32":
        return {
            "restarting": False,
            "version": staged["version"],
            "source_dir": str(source_dir),
            "message": f"Pembaruan v{staged['version']} tersimpan di {source_dir}. Jalankan dari Cliepp.exe agar restart & timpa otomatis.",
        }

    target_dir = Path(sys.executable).resolve().parent
    dst_internal = target_dir / "_internal"
    pid = os.getpid()
    stage_dir = Path(staged["stage_dir"])
    staged_file = _staged_path()
    log_file = _apply_log_path()
    err_file = _apply_error_path()
    update_kind = str(staged.get("update_kind") or "full").lower()

    def _ps_quote(p: Path | str) -> str:
        return "'" + str(p).replace("'", "''") + "'"

    if update_kind == "patch":
        phase1_lines = [
            f"if (Test-Path -LiteralPath {_ps_quote(src_internal / 'clipx')}) {{",
            f"  & robocopy {_ps_quote(src_internal / 'clipx')} {_ps_quote(dst_internal / 'clipx')} /MIR /IS /IT /R:20 /W:1 /NP /LOG+:$log | Out-Null",
            "  if ($LASTEXITCODE -ge 8) { $ok = $false; $errMsg = \"Gagal menyalin _internal\\\\clipx (kode $LASTEXITCODE).\" }",
            "}",
            f"if ($ok -and (Test-Path -LiteralPath {_ps_quote(src_internal / 'models')})) {{",
            f"  & robocopy {_ps_quote(src_internal / 'models')} {_ps_quote(dst_internal / 'models')} /E /IS /IT /R:20 /W:1 /NP /LOG+:$log | Out-Null",
            "  if ($LASTEXITCODE -ge 8) { $ok = $false; $errMsg = \"Gagal menyalin _internal\\\\models (kode $LASTEXITCODE).\" }",
            "}",
            f"if ($ok -and (Test-Path -LiteralPath {_ps_quote(src_internal / 'base_library.zip')})) {{",
            f"  & robocopy {_ps_quote(src_internal)} {_ps_quote(dst_internal)} base_library.zip /IS /IT /R:20 /W:1 /NP /LOG+:$log | Out-Null",
            "  if ($LASTEXITCODE -ge 8) { $ok = $false; $errMsg = \"Gagal menyalin base_library.zip (kode $LASTEXITCODE).\" }",
            "}",
        ]
    else:
        phase1_lines = [
            f"& robocopy {_ps_quote(src_internal)} {_ps_quote(dst_internal)} /MIR /IS /IT /R:20 /W:1 /NP /LOG+:$log | Out-Null",
            "if ($LASTEXITCODE -ge 8) { $ok = $false; $errMsg = \"Gagal menyalin folder _internal (kode $LASTEXITCODE).\" }",
        ]

    src_index = src_internal / "clipx" / "static" / "index.html"
    dst_index = dst_internal / "clipx" / "static" / "index.html"
    phase1_block = "\n".join(phase1_lines)
    relaunch_cmd = f"Start-Process -FilePath {_ps_quote(target_dir / 'Cliepp.exe')}\n" if relaunch else ""

    # Two-phase atomic apply: mirror _internal first and verify before replacing Cliepp.exe so version never outpaces app files.
    ps_script = (
        f"$pidToWait = {pid}\n"
        f"$targetDir = {_ps_quote(target_dir)}\n"
        f"$log = {_ps_quote(log_file)}\n"
        f"$errFile = {_ps_quote(err_file)}\n"
        "$p = Get-Process -Id $pidToWait -ErrorAction SilentlyContinue\n"
        "if ($p) { try { $null = $p.WaitForExit(30000) } catch {} }\n"
        "for ($i = 0; $i -lt 40; $i++) {\n"
        "  $busy = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { try { $_.Id -ne $PID -and $_.Path -and $_.Path.StartsWith($targetDir, [System.StringComparison]::OrdinalIgnoreCase) } catch { $false } })\n"
        "  if ($busy.Count -eq 0) { break }\n"
        "  Start-Sleep -Milliseconds 200\n"
        "}\n"
        "Start-Sleep -Milliseconds 600\n"
        "New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($log)) -Force -ErrorAction SilentlyContinue | Out-Null\n"
        "Remove-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue\n"
        "Remove-Item -LiteralPath $errFile -Force -ErrorAction SilentlyContinue\n"
        "$ok = $true\n"
        "$errMsg = ''\n"
        f"{phase1_block}\n"
        f"if ($ok -and (Test-Path -LiteralPath {_ps_quote(src_index)})) {{\n"
        f"  $dstIdx = Get-Item -LiteralPath {_ps_quote(dst_index)} -ErrorAction SilentlyContinue\n"
        f"  $srcIdx = Get-Item -LiteralPath {_ps_quote(src_index)} -ErrorAction SilentlyContinue\n"
        "  if (-not $dstIdx -or $dstIdx.Length -ne $srcIdx.Length) { $ok = $false; $errMsg = 'Verifikasi index.html setelah salin gagal.' }\n"
        "}\n"
        "if ($ok) {\n"
        f"  & robocopy {_ps_quote(source_dir)} $targetDir /LEV:1 /IS /IT /XF portable.txt .env /R:20 /W:1 /NP /LOG+:$log | Out-Null\n"
        "  if ($LASTEXITCODE -ge 8) { $ok = $false; $errMsg = \"Gagal menyalin Cliepp.exe (kode $LASTEXITCODE).\" }\n"
        f"  $dstExe = Get-Item -LiteralPath {_ps_quote(target_dir / 'Cliepp.exe')} -ErrorAction SilentlyContinue\n"
        f"  $srcExe = Get-Item -LiteralPath {_ps_quote(source_dir / 'Cliepp.exe')} -ErrorAction SilentlyContinue\n"
        "  if (-not $dstExe -or $dstExe.Length -ne $srcExe.Length) { $ok = $false; $errMsg = 'Verifikasi Cliepp.exe setelah salin gagal.' }\n"
        "}\n"
        "if ($ok) {\n"
        f"  Remove-Item -LiteralPath {_ps_quote(staged_file)} -Force -ErrorAction SilentlyContinue\n"
        f"  Remove-Item -LiteralPath {_ps_quote(stage_dir)} -Recurse -Force -ErrorAction SilentlyContinue\n"
        "} else {\n"
        "  if (-not $errMsg) { $errMsg = 'Pembaruan gagal disalin.' }\n"
        "  [IO.File]::WriteAllText($errFile, ($errMsg + ' Cek log: data\\\\updates\\\\apply.log'), [System.Text.UTF8Encoding]::new($false))\n"
        "}\n"
        f"{relaunch_cmd}"
    )
    encoded = base64.b64encode(ps_script.encode("utf-16le")).decode("ascii")
    new_group = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
    breakaway = getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0x01000000)
    base_flags = CREATE_NO_WINDOW | new_group
    cmd = ["powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded]
    try:
        subprocess.Popen(cmd, creationflags=base_flags | breakaway, close_fds=True)
    except OSError:
        subprocess.Popen(cmd, creationflags=base_flags, close_fds=True)
    threading.Timer(0.35, lambda: os._exit(0)).start()
    return {"restarting": True, "version": staged["version"], "message": f"Memasang v{staged['version']} dan memulai ulang..."}
