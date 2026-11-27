"""Deterministic social description footer; no model needed."""

import re
from urllib.parse import urlsplit


def parse_tags(value):
    tags = []
    for token in re.split(r"[,\s]+", value):
        tag = "".join(c for c in token.lstrip("#") if c.isalnum() or c == "_")
        if tag and tag.lower() not in [t.lower() for t in tags]:
            tags.append(tag)
    if value.strip() and not tags:
        raise ValueError("Enter at least one hashtag.")
    return tags[:5]


def source_label(source):
    if not source:
        return ""
    parts = urlsplit(source)
    if (parts.scheme not in {"http", "https"} or not parts.hostname or parts.username or parts.password
            or any(c.isspace() or ord(c) < 32 for c in source)):
        raise ValueError("Source link must be an http(s) URL.")
    parts.port  # Reject malformed ports, too.
    host = parts.hostname.lower()
    for hosts, label in ((["youtube.com", "youtu.be"], "Youtube"), (["tiktok.com"], "TikTok"),
                         (["instagram.com"], "Instagram"), (["twitch.tv"], "Twitch"),
                         (["x.com", "twitter.com"], "X"), (["kick.com"], "Kick"),
                         (["facebook.com", "fb.watch"], "Facebook")):
        if any(host == domain or host.endswith("." + domain) for domain in hosts):
            return label
    return "Link"


def strip_footer(body):
    return re.sub(r"(?:\n|^)[ \t]*Sc[ \t]*:[ \t]*\n(?:[^\n]+: https?://[^\s]+[ \t]*(?:\n|$))+\s*$", "",
                  re.sub(r"(?:\n|^)[ \t]*(?:#[\w]+[ \t]*)+(?:\n[ \t]*(?:#[\w]+[ \t]*)+)*\s*$", "", body)).strip()


def parse_sources(value):
    values = value.splitlines() if isinstance(value, str) else value
    sources = []
    for line, raw in enumerate(values, 1):
        source = raw.strip()
        if not source:
            continue
        try:
            source_label(source)
        except ValueError as error:
            raise ValueError(f"Source line {line}: {error}") from error
        if source not in sources:
            sources.append(source)
    if len(sources) > 5:
        raise ValueError("Source links: use at most 5 links.")
    return sources


def compose_description(body, tags=(), source=()):
    sources = parse_sources(source)
    footer = "\n\n".join(part for part in (
        "Sc :\n" + "\n".join(f"{source_label(url)}: {url}" for url in sources) if sources else "", " ".join("#" + tag for tag in tags)) if part)
    if len(footer) > 2200:
        raise ValueError("Hashtags and source link must fit within 2200 characters.")
    if tags:
        body = re.sub(r"(?<!\w)#[\w]+", "", body)
        body = re.sub(r"[ \t]+", " ", body)
    body = body.strip()[:max(0, 2200 - len(footer) - (2 if footer else 0))].rstrip()
    return "\n\n".join(part for part in (body, footer) if part)
