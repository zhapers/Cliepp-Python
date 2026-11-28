# Cliepp Design System

## Mode & Direction
- **Primary mode:** Operate (desktop video-clipping studio inside `pywebview` / WebView2).
- **Visual world:** Quiet obsidian editing room paired with restrained Signal Gold (`#F5C451`) reserved strictly for primary actions, active selections, and focus states.
- **Anti-slop rules:** No nested cards (boxes inside boxes), no ghost cards (border + heavy drop shadow combined), no decorative pulsing status dots, no competing primary yellow buttons inside lists/navbars, and progressive disclosure on the Home studio intake.

## Color Tokens
- `--bg-base`: `#0C0C0E` (canvas stage & recessed wells)
- `--bg-surface`: `#141417` (primary panels, sidebars, topbar)
- `--bg-elevated`: `#1C1C21` (inputs, secondary buttons, popovers)
- `--bg-hover`: `#25252C` (interactive hover fills)
- `--border-subtle`: `rgba(255, 255, 255, 0.08)`
- `--line`: `rgba(255, 255, 255, 0.11)`
- `--border-strong`: `rgba(255, 255, 255, 0.17)`
- `--accent-primary`: `#F5C451` (primary CTA, active editor bounds, focus ring)
- `--accent-hover`: `#FFD166`
- `--accent-tint`: `rgba(245, 196, 81, 0.14)`
- `--text-primary`: `#F5F6F8`
- `--text-secondary`: `#B4BAC4`
- `--text-muted`: `#8B93A1`
- Semantic states: `--ok: #8FD694`, `--err: #F0857A`, `--warn: #F5C451`.

## Typography
- **Sans:** `"IBM Plex Sans", "Segoe UI", system-ui, sans-serif` (self-hosted variable `.woff2` in `clipx/static/fonts/`)
- **Mono:** `"IBM Plex Mono", "Cascadia Mono", Consolas, ui-monospace, monospace` (self-hosted 400/500/600 `.woff2` for timecodes, resolutions, counts, paths, and bitrates, always `tabular-nums`)
- **Scale:** Compact fixed `px` steps (`11px`–`15px` UI controls, `22px` view headings with `-0.025em` tracking).

## Elevation & Surface Rules
- **Grounded panels:** Hairline border (`1px solid var(--line)`), zero box-shadow.
- **Floating dialogs & popovers:** Hairline ring shadow (`0 0 0 1px rgba(255, 255, 255, 0.09)`) + offset shadow (`0 24px 56px -12px rgba(0, 0, 0, 0.72)`), zero `1px border` rule.
- **Settings / Asset lists:** Flat hairline dividers (`border-bottom: 1px solid var(--line-soft)`) instead of stacked inner cards.

## Home Studio (`#/new`) Architecture
1. Single focused intake surface (`.home-studio`, max-width `840px`): Dropzone + YouTube URL input on top, separated by a hairline border from a compact action dock (`Clips`, `Layout` drawer trigger, `Advanced options` drawer trigger, right-aligned primary `Cari Momen` button).
2. Both the 19-template **Layout picker** and **Advanced options** start collapsed and open in-place on demand (`aria-expanded` drawers, mutually exclusive).
3. **Project Saya** lives cleanly below (`max-width: 1120px`) with neutral `Buka` actions so only one primary yellow CTA leads the screen.
