# clipx colour palette

Source of truth: `:root` in `clipx/static/app.css`. Change colours there, not here.
Dark warm charcoal, one yellow accent. No gradients (except the tiny 9:16 placeholder), no purple, no glass.

## Ground and surfaces

| Token | Value | Use |
|---|---|---|
| `--bg` | `#100f0e` | app background |
| `--side` | `#151413` | top bar, side rails |
| `--panel` | `#191817` | panels, cards |
| `--panel-2` | `#211f1d` | inputs, menus, hover |
| `--panel-3` | `#2a2826` | menu hover, raised items |
| (stage) | `#0a0908` | video preview, timeline video track, watermark stage |

## Lines (white alpha)

| Token | Value | Use |
|---|---|---|
| `--line-soft` | `rgba(255,255,255,.06)` | dividers, bar borders |
| `--line` | `rgba(255,255,255,.085)` | panel and input borders |
| `--line-strong` | `rgba(255,255,255,.16)` | hover borders, emphasis |

## Text

| Token | Value | Contrast on `--bg` | Use |
|---|---|---|---|
| `--ink` | `#f3f1ec` | 17.0:1 | body, headings |
| `--muted` | `#a7a29a` | 7.5:1 | labels, secondary text |
| `--dim` | `#8f8a82` | 5.6:1 (4.8:1 on `--panel-2`) | hints, disabled-ish |

## Accent (yellow "edit light")

Only for primary action, selection, playhead, handles, active tab, focus ring.

| Token | Value | Use |
|---|---|---|
| `--accent` | `#ffd166` | primary button, active state, playhead (13.3:1 on bg) |
| (accent hover) | `#ffdb85` | primary button hover |
| `--accent-ink` | `#1d1600` | text on accent (12.5:1) |
| `--accent-soft` | `rgba(255,209,102,.13)` | selected row/chip fill |
| `--accent-line` | `rgba(255,209,102,.42)` | selected border |
| (selection) | `rgba(255,209,102,.28)` | `::selection` |
| (drop zone over) | `#26221a` | drag-over fill |

## Status

| Token | Value | Use |
|---|---|---|
| `--ok` | `#8fd694` | success text, ready badge (11.1:1) |
| `--err` | `#f08a7e` | error text (7.9:1) |
| `--warn` | `#e2b053` | warning text (9.6:1) |
| (error box) | bg `#2a1714`, text `#ffc2b9` | error panel |
| (warn box) | bg `rgba(226,176,83,.1)`, text `#f0cf8a` | warning panel |

## Timeline blocks

| Block | Fill | Border | Text |
|---|---|---|---|
| clip | `#3b321a` | `#6e5c27` | `#f6e2a8` |
| hook | `#1f2f3d` | `#39597a` | `#cfe4f7` |
| watermark | `#1d3330` | `#36645c` | `#c8eae3` |

## Editor overlays

| Use | Value |
|---|---|
| snap guide (hit) | `#ff4fd8` (magenta, only while dragging) |
| layout pane A / B / C / D | `--accent`, `#d9a441`, `#5ec8f2`, `#c58af9` |
| transparency checker | `#2c2a27` / `#1c1b19`, 16px |
| scrollbar thumb | `#3b3835`, hover `#57534d`, active `--muted` |
| shadow | `0 8px 24px -6px rgba(0,0,0,.55), 0 2px 6px rgba(0,0,0,.3)` |

## Render defaults (output video, not UI)

| Use | Value |
|---|---|
| caption text / active word / outline | `#FFFFFF` / `#FFD700` / `#101418` |
| layout background colour | `#101014` |
| pane border | `#ffffff` |
| chroma key default | `#00ff00` |

## Other tokens

`--radius 10px`, `--r-sm 6px`, `--h 32px`, `--h-sm 28px`, `--t 150ms`, `--ease cubic-bezier(.16,1,.3,1)`,
fonts `Geist` (UI) and `Geist Mono` (numbers, timecode, paths).

## CSS template

```css
:root {
  color-scheme: dark;
  --bg: #100f0e; --side: #151413; --panel: #191817; --panel-2: #211f1d; --panel-3: #2a2826;
  --line: rgba(255,255,255,.085); --line-soft: rgba(255,255,255,.06); --line-strong: rgba(255,255,255,.16);
  --ink: #f3f1ec; --muted: #a7a29a; --dim: #8f8a82;
  --accent: #ffd166; --accent-ink: #1d1600; --accent-soft: rgba(255,209,102,.13); --accent-line: rgba(255,209,102,.42);
  --ok: #8fd694; --err: #f08a7e; --warn: #e2b053;
  --radius: 10px; --r-sm: 6px; --h: 32px; --h-sm: 28px;
  --ease: cubic-bezier(.16,1,.3,1); --t: 150ms;
  --shadow: 0 8px 24px -6px rgba(0,0,0,.55), 0 2px 6px rgba(0,0,0,.3);
  --sans: "Geist", "Segoe UI", system-ui, sans-serif;
  --mono: "Geist Mono", "Cascadia Mono", Consolas, ui-monospace, monospace;
}
```
