"""AI token usage tracking, token-saving preferences, and unlimited optional AI skills."""

from __future__ import annotations

import math
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4
import json

from . import storage

USAGE_FILE = "ai-usage.json"
PREFS_FILE = "ai-prefs.json"
SKILLS_FILE = "ai-skills.json"
SKILL_SCOPES = ("all", "analyze", "hook", "translate", "typos")
MAX_USAGE_EVENTS = 5000  # shortcut: 5000-event cap in JSON, move to SQLite if long-term analytics needed

DEFAULT_USD_TO_IDR = 16300.0
DEFAULT_PRICING: dict[str, dict[str, float]] = {
    "gpt-4o-mini": {"input": 0.15, "cached": 0.075, "output": 0.60},
    "gpt-4o": {"input": 2.50, "cached": 1.25, "output": 10.00},
    "gpt-4.1-mini": {"input": 0.40, "cached": 0.10, "output": 1.60},
    "gemini-2.5-flash": {"input": 0.15, "cached": 0.0375, "output": 0.60},
    "gemini-2.5-pro": {"input": 1.25, "cached": 0.3125, "output": 10.00},
    "llama-3.3-70b-versatile": {"input": 0.59, "cached": 0.59, "output": 0.79},
    "llama-3.1-8b-instant": {"input": 0.05, "cached": 0.05, "output": 0.08},
    "deepseek-chat": {"input": 0.27, "cached": 0.07, "output": 1.10},
    "claude-opus-5-5": {"input": 15.00, "cached": 1.50, "output": 75.00},
}

AI_PREFS_DEFAULTS = {
    "auto_polish_hook": True,
    "hook_rounds": 2,
    "max_transcript_chars": 200_000,
    "slice_prompt_ranges": True,
}

_LOCK = threading.RLock()


def _path(name: str) -> Path:
    return storage.config_dir() / name


def _read_json(name: str, fallback):
    try:
        return json.loads(_path(name).read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return fallback


def _match_rate(model: str, custom_rates: dict) -> dict[str, float]:
    norm = (model or "").strip().lower()
    tail = norm.rsplit("/", 1)[-1]
    for source in (custom_rates, DEFAULT_PRICING):
        if norm in source:
            return source[norm]
        if tail in source:
            return source[tail]
    for source in (custom_rates, DEFAULT_PRICING):
        for key, rate in sorted(source.items(), key=lambda kv: -len(kv[0])):
            if key.lower() in norm or key.lower() in tail:
                return rate
    return {"input": 0.0, "cached": 0.0, "output": 0.0}


def _rate_tuple(rate: dict) -> dict[str, float]:
    out = {}
    for k in ("input", "cached", "output"):
        v = rate.get(k, 0.0)
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0:
            raise ValueError(f"Tarif '{k}' harus angka >= 0")
        out[k] = float(v)
    return out


def _load_usage_store() -> dict:
    raw = _read_json(USAGE_FILE, {})
    if not isinstance(raw, dict):
        raw = {}
    rate_idr = raw.get("usd_to_idr", DEFAULT_USD_TO_IDR)
    if isinstance(rate_idr, bool) or not isinstance(rate_idr, (int, float)) or not math.isfinite(rate_idr) or rate_idr <= 0:
        rate_idr = DEFAULT_USD_TO_IDR
    pricing = {}
    if isinstance(raw.get("pricing"), dict):
        for k, v in raw["pricing"].items():
            if isinstance(k, str) and k.strip() and isinstance(v, dict):
                try:
                    pricing[k.strip()] = _rate_tuple(v)
                except ValueError:
                    continue
    events = raw.get("events") if isinstance(raw.get("events"), list) else []
    return {"usd_to_idr": float(rate_idr), "pricing": pricing, "events": events}


def extract_usage(data: dict, messages: list[dict], reply_text: str) -> dict:
    """Read token usage from OpenAI-compatible response, falling back to char/4 estimation."""
    usage = data.get("usage") if isinstance(data, dict) else None
    if isinstance(usage, dict):
        inp = usage.get("prompt_tokens")
        if inp is None:
            inp = usage.get("input_tokens")
        out = usage.get("completion_tokens")
        if out is None:
            out = usage.get("output_tokens")
        details = usage.get("prompt_tokens_details") if isinstance(usage.get("prompt_tokens_details"), dict) else {}
        cached = (
            details.get("cached_tokens")
            if details.get("cached_tokens") is not None
            else usage.get("prompt_cache_hit_tokens")
        )
        if cached is None:
            cached = usage.get("cache_read_input_tokens") or 0
        if isinstance(inp, (int, float)) and isinstance(out, (int, float)):
            i_val = max(0, int(inp))
            c_val = max(0, min(i_val, int(cached or 0)))
            o_val = max(0, int(out))
            return {"input": i_val, "cached": c_val, "output": o_val, "estimated": False}
    in_chars = sum(len(str(m.get("content") or "")) for m in (messages or []) if isinstance(m, dict))
    return {
        "input": max(1, (in_chars + 3) // 4),
        "cached": 0,
        "output": max(1, (len(reply_text or "") + 3) // 4),
        "estimated": True,
    }


def record_usage(model: str, feature: str, input_tokens: int, cached_tokens: int, output_tokens: int, *, estimated: bool = False) -> None:
    with _LOCK:
        store = _load_usage_store()
        store["events"].append({
            "ts": int(time.time()),
            "model": str(model or "unknown")[:120],
            "feature": str(feature or "other")[:32],
            "input": max(0, int(input_tokens)),
            "cached": max(0, min(int(input_tokens), int(cached_tokens))),
            "output": max(0, int(output_tokens)),
            "estimated": bool(estimated),
        })
        if len(store["events"]) > MAX_USAGE_EVENTS:
            store["events"] = store["events"][-MAX_USAGE_EVENTS:]
        storage._write_json_atomic(_path(USAGE_FILE), store)


def reset_usage() -> dict:
    with _LOCK:
        store = _load_usage_store()
        store["events"] = []
        storage._write_json_atomic(_path(USAGE_FILE), store)
    return usage_summary()


def save_pricing(*, usd_to_idr: float | None = None, pricing: dict | None = None) -> dict:
    with _LOCK:
        store = _load_usage_store()
        if usd_to_idr is not None:
            if isinstance(usd_to_idr, bool) or not math.isfinite(usd_to_idr) or usd_to_idr <= 0 or usd_to_idr > 1_000_000:
                raise ValueError("Kurs USD -> IDR harus > 0")
            store["usd_to_idr"] = float(usd_to_idr)
        if pricing is not None:
            if not isinstance(pricing, dict) or len(pricing) > 100:
                raise ValueError("Daftar tarif tidak valid")
            cleaned = {}
            for name, rate in pricing.items():
                if not isinstance(name, str) or not name.strip() or len(name.strip()) > 120 or not isinstance(rate, dict):
                    raise ValueError("Nama model & tarif tidak valid")
                cleaned[name.strip()] = _rate_tuple(rate)
            store["pricing"] = cleaned
        storage._write_json_atomic(_path(USAGE_FILE), store)
    return usage_summary()


def _cutoff_ts(period: str) -> int:
    now = datetime.now(timezone.utc)
    if period == "today":
        start = now.astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
        return int(start.timestamp())
    if period == "7d":
        return int(now.timestamp()) - 7 * 86400
    if period == "30d":
        return int(now.timestamp()) - 30 * 86400
    return 0


def usage_summary(period: str = "all") -> dict:
    if period not in {"today", "7d", "30d", "all"}:
        raise ValueError("Periode harus today, 7d, 30d, atau all")
    with _LOCK:
        store = _load_usage_store()
    cutoff = _cutoff_ts(period)
    rate_idr = store["usd_to_idr"]
    custom_rates = store["pricing"]
    totals = {
        "requests": 0, "input_tokens": 0, "cached_tokens": 0,
        "output_tokens": 0, "total_tokens": 0, "cost_usd": 0.0, "cost_idr": 0.0,
        "estimated_count": 0,
    }
    models: dict[str, dict] = {}
    features: dict[str, dict] = {}

    for ev in store["events"]:
        if not isinstance(ev, dict) or int(ev.get("ts") or 0) < cutoff:
            continue
        model = str(ev.get("model") or "unknown")
        feat = str(ev.get("feature") or "other")
        inp = max(0, int(ev.get("input") or 0))
        cac = max(0, min(inp, int(ev.get("cached") or 0)))
        out = max(0, int(ev.get("output") or 0))
        est = bool(ev.get("estimated"))

        rate = _match_rate(model, custom_rates)
        uncached = max(0, inp - cac)
        cost_usd = (uncached * rate["input"] + cac * rate["cached"] + out * rate["output"]) / 1_000_000.0
        cost_idr = cost_usd * rate_idr

        totals["requests"] += 1
        totals["input_tokens"] += inp
        totals["cached_tokens"] += cac
        totals["output_tokens"] += out
        totals["total_tokens"] += inp + out
        totals["cost_usd"] += cost_usd
        totals["cost_idr"] += cost_idr
        if est:
            totals["estimated_count"] += 1

        row = models.setdefault(model, {
            "model": model, "requests": 0, "input": 0, "cached": 0,
            "output": 0, "total": 0, "cost_usd": 0.0, "cost_idr": 0.0,
        })
        row["requests"] += 1
        row["input"] += inp
        row["cached"] += cac
        row["output"] += out
        row["total"] += inp + out
        row["cost_usd"] += cost_usd
        row["cost_idr"] += cost_idr

        frow = features.setdefault(feat, {"feature": feat, "requests": 0, "total_tokens": 0})
        frow["requests"] += 1
        frow["total_tokens"] += inp + out

    totals["cost_usd"] = round(totals["cost_usd"], 4)
    totals["cost_idr"] = round(totals["cost_idr"], 2)
    by_model = sorted(models.values(), key=lambda x: (-x["total"], -x["requests"]))
    for row in by_model:
        row["cost_usd"] = round(row["cost_usd"], 4)
        row["cost_idr"] = round(row["cost_idr"], 2)
    by_feature = sorted(features.values(), key=lambda x: -x["total_tokens"])
    return {
        "period": period,
        "usd_to_idr": rate_idr,
        "pricing": {**DEFAULT_PRICING, **custom_rates},
        "custom_pricing": custom_rates,
        "totals": totals,
        "by_model": by_model,
        "by_feature": by_feature,
    }


def validate_ai_prefs(data: dict) -> dict:
    if not isinstance(data, dict) or set(data) - AI_PREFS_DEFAULTS.keys():
        raise ValueError("Pengaturan AI tidak dikenal")
    merged = {**AI_PREFS_DEFAULTS, **data}
    for key in ("auto_polish_hook", "slice_prompt_ranges"):
        if not isinstance(merged[key], bool):
            raise ValueError(f"{key} harus boolean")
    rounds = merged["hook_rounds"]
    if isinstance(rounds, bool) or not isinstance(rounds, int) or rounds not in {1, 2}:
        raise ValueError("hook_rounds harus 1 atau 2")
    max_chars = merged["max_transcript_chars"]
    if isinstance(max_chars, bool) or not isinstance(max_chars, int) or not 10_000 <= max_chars <= 400_000:
        raise ValueError("max_transcript_chars harus antara 10.000 dan 400.000")
    return merged


def load_ai_prefs() -> dict:
    raw = _read_json(PREFS_FILE, {})
    try:
        return validate_ai_prefs(raw if isinstance(raw, dict) else {})
    except ValueError:
        return dict(AI_PREFS_DEFAULTS)


def save_ai_prefs(patch: dict) -> dict:
    with _LOCK:
        merged = validate_ai_prefs({**load_ai_prefs(), **patch})
        storage._write_json_atomic(_path(PREFS_FILE), merged)
        return merged


def _clean_scope(scope) -> list[str]:
    if scope is None:
        return ["all"]
    if not isinstance(scope, list) or not scope:
        raise ValueError("Cakupan skill wajib diisi")
    cleaned = []
    for item in scope:
        if not isinstance(item, str) or item not in SKILL_SCOPES:
            raise ValueError(f"Cakupan skill tidak valid: {item}")
        if item not in cleaned:
            cleaned.append(item)
    return ["all"] if "all" in cleaned else cleaned


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def list_skills() -> list[dict]:
    with _LOCK:
        raw = _read_json(SKILLS_FILE, [])
        if not isinstance(raw, list):
            return []
        out = []
        for item in raw:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                continue
            name = str(item.get("name") or "").strip()
            content = str(item.get("content") or "").strip()
            if not name or not content:
                continue
            try:
                scope = _clean_scope(item.get("scope") or ["all"])
            except ValueError:
                scope = ["all"]
            out.append({
                "id": item["id"],
                "name": name[:120],
                "enabled": bool(item.get("enabled", True)),
                "scope": scope,
                "content": content[:50_000],
                "approx_tokens": max(1, (len(content) + 3) // 4),
                "updated": str(item.get("updated") or ""),
            })
        return out


def _save_skills(items: list[dict]) -> list[dict]:
    persisted = [{k: s[k] for k in ("id", "name", "enabled", "scope", "content", "updated")} for s in items]
    storage._write_json_atomic(_path(SKILLS_FILE), persisted)
    return list_skills()


def create_skill(name: str, content: str, *, enabled: bool = True, scope: list[str] | None = None) -> dict:
    clean_name = (name or "").strip()
    clean_content = (content or "").strip()
    if not clean_name or len(clean_name) > 120:
        raise ValueError("Nama skill harus 1-120 karakter")
    if not clean_content or len(clean_content) > 50_000:
        raise ValueError("Isi instruksi skill harus 1-50.000 karakter")
    entry = {
        "id": uuid4().hex[:12],
        "name": clean_name,
        "enabled": bool(enabled),
        "scope": _clean_scope(scope),
        "content": clean_content,
        "updated": _now_iso(),
    }
    with _LOCK:
        items = list_skills()
        items.append(entry)
        saved = _save_skills(items)
        return next(s for s in saved if s["id"] == entry["id"])


def update_skill(sid: str, patch: dict) -> dict:
    with _LOCK:
        items = list_skills()
        target = next((s for s in items if s["id"] == sid), None)
        if target is None:
            raise ValueError("Skill tidak ditemukan")
        if "name" in patch and patch["name"] is not None:
            name = str(patch["name"]).strip()
            if not name or len(name) > 120:
                raise ValueError("Nama skill harus 1-120 karakter")
            target["name"] = name
        if "content" in patch and patch["content"] is not None:
            content = str(patch["content"]).strip()
            if not content or len(content) > 50_000:
                raise ValueError("Isi instruksi skill harus 1-50.000 karakter")
            target["content"] = content
        if "enabled" in patch and patch["enabled"] is not None:
            target["enabled"] = bool(patch["enabled"])
        if "scope" in patch and patch["scope"] is not None:
            target["scope"] = _clean_scope(patch["scope"])
        target["updated"] = _now_iso()
        saved = _save_skills(items)
        return next(s for s in saved if s["id"] == sid)


def delete_skill(sid: str) -> None:
    with _LOCK:
        items = list_skills()
        next_items = [s for s in items if s["id"] != sid]
        if len(next_items) == len(items):
            raise ValueError("Skill tidak ditemukan")
        _save_skills(next_items)


def build_skills_prompt(feature: str) -> str:
    if feature not in {"analyze", "hook", "translate", "typos"}:
        return ""
    active = [
        s for s in list_skills()
        if s["enabled"] and ("all" in s["scope"] or feature in s["scope"])
    ]
    if not active:
        return ""
    blocks = [f"### {s['name']}\n{s['content']}" for s in active]
    return (
        "\n\n[User AI Skills — follow these style/editorial guidelines while strictly keeping the required JSON output format]\n"
        + "\n\n".join(blocks)
    )
