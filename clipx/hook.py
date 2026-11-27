"""Hook heuristic adapted from Jake Schincariol's MIT youtube-agent-skill.

Low scores invite review; high scores never promise views. See THIRD-PARTY.md.
"""

import json
import re
from pathlib import Path

FORMULAS = json.loads(Path(__file__).with_name("hooks.json").read_text(encoding="utf-8"))["hooks"]
FILLER = set("basically actually literally just really very so kind sort like guys hey welcome today video subscribe channel sih dong deh kayak banget gaes halo".split())
VAGUE = set("amazing incredible insane crazy huge massive game changer secret powerful ultimate best revolutionary mind blowing unbelievable gila keren mantap terbaik".split())
CONCRETE = re.compile(r"\b(\d[\d,.]*\s?(%|k|m|x|s|m|h)?|\$\d|\d+\s?(second|minute|hour|day|week|month|year)s?|\d+\s?(detik|menit|jam|hari|minggu|bulan|tahun))\b", re.I)
ADDRESS = re.compile(r"\b(you|your|you're|youre|yourself|kamu|lo|lu|elo|anda|kalian)\b", re.I)
STAKE = re.compile(r"\b(lose|lost|wasting|waste|quit|fail|broke|cost|risk|before|stop|never|die|dying|dead|rugi|gagal|hilang|jangan|berhenti|bahaya|mati|sebelum)\b", re.I)
CURIOSITY = re.compile(r"\b(why|how|what|which|until|before|but|nobody|almost|except|reason|actually|kenapa|gimana|bagaimana|apa|siapa|tapi|ternyata|rahasia|padahal|kecuali)\b", re.I)
TIPS = {
    "SPECIFICITY": "swap one adjective for a number, a name or a date",
    "ADDRESS": "say 'you' (or its equivalent in the requested language) in the first six words",
    "STAKES": "name what it costs them to keep doing it the current way",
    "CURIOSITY": "cut the half of the sentence that answers itself",
    "BREVITY": "9 to 24 words. Read it out loud and stop where you run out of breath",
}


def score(text: str) -> dict:
    words = re.findall(r"[a-z0-9'%$.]+", text.lower())
    specificity = (34 + len(CONCRETE.findall(text)) * 22
                   - (sum(word in VAGUE for word in words) + len(re.findall(r"\bluar biasa\b", text, re.I))) * 16
                   - sum(word in FILLER for word in words) * 5
                   + min(18, 6 * sum(word[:1].isupper() for word in text.split()[1:]))) if words else 0
    n = len(words)
    brevity = (100 if 9 <= n <= 24 else max(30, 100 - (9 - n) * 11)
               if n < 9 else max(10, 100 - (n - 24) * 7)) if n else 0
    parts = {
        "SPECIFICITY": specificity,
        "ADDRESS": 26 + len(ADDRESS.findall(text)) * 20 + (30 if ADDRESS.search(" ".join(text.split()[:6])) else 0),
        "STAKES": 22 + len(STAKE.findall(text)) * 26 + (14 if CONCRETE.search(text) else 0),
        "CURIOSITY": 24 + len(CURIOSITY.findall(text)) * 17 + (18 if text.strip().endswith("?") else 0)
                     - (18 if re.search(r"\b(because|so that|which means)\b", text, re.I) else 0),
        "BREVITY": brevity,
    }
    parts = {name: max(0, min(100, value)) for name, value in parts.items()}
    verdict = round(0.6 * (sum(parts.values()) / len(parts)) + 0.4 * min(parts.values()))
    weakest = min(parts, key=parts.get)
    formula, hits = "Unclassified", 0
    for item in FORMULAS:
        matched = sum(bool(re.search(pattern, text, re.I)) for pattern in item["match"])
        if matched > hits:
            formula, hits = item["name"], matched
    return {"verdict": verdict, "band": "STRONG" if verdict >= 72 else "WORKABLE" if verdict >= 55 else "WEAK",
            "weakest": weakest, "tip": TIPS[weakest], "formula": formula}
