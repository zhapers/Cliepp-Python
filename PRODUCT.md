# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(Rendered inside a Windows desktop window via pywebview/WebView2; window 980x640 up to 1920x1080, opens maximized.)

## Users
Solo content creators cutting their own podcasts/streams into Shorts/Reels/TikTok, and editors/agencies producing many clips for clients. Simple path first, advanced controls reachable when needed (progressive disclosure).

## Product Purpose
clipx turns a long video (local file or YouTube link) into captioned vertical clips: AI picks highlights, the user reviews and edits each clip (crop, layouts, captions, hook, branding, background removal), then exports. Success: a publishable clip in minutes, with full control when wanted.

## Positioning
Local desktop app, no telemetry, any OpenAI-compatible LLM with the user's own key, single-pass ffmpeg rendering, offline after setup.

## Operating Context
Long editing sessions on a laptop/desktop; keyboard + mouse; dark rooms. Workflow: New project -> Analyze -> Projects/clip list -> Clip editor (preview, inspector tabs, timeline) -> Render/export dialog -> Jobs.

## Capabilities and Constraints
- Views: New, Projects, Project, Editor, Settings. Top bar with File/Edit/View menus, Jobs popover, model pill.
- Editor: crop modes (blur/center/face/manual/split/free/layout templates), captions, hook, watermark/branding, remove background, export settings, GPU encoder.
- Icons: Bootstrap Icons vendored as inline SVG sprite; no runtime network fetch for UI assets.
- Plain HTML/CSS/JS in `clipx/static/` (no framework, no build step).
- Must stay responsive and leak-free; no per-frame allocations in preview loops.

## Brand Commitments
Name "clipx". Dark theme with yellow/gold accent must be kept (user-confirmed). Layout structure may borrow from Concat (jub0t/Concat) but colours stay clipx.

## Evidence on Hand
No testimonials, customers or benchmarks. Do not invent any.

## Product Principles
1. Fast default path; depth on demand.
2. Direct manipulation on the preview beats numeric forms, but every value is also typeable.
3. Nothing leaves the machine unless the user asked (LLM call, model download, YouTube fetch).
4. Fluid, never stiff: drags, snaps and resizes feel continuous.

## Design Direction (user-stated, binding)
Modern, minimalist, refined ("fancy") look; symmetric, not stiff; responsive. Keep dark + yellow accent. No AI-slop patterns (no generic gradients, glassmorphism spam, emoji icons, card-in-card, purple glows, filler copy).
