## Core Design System

These rules apply to ALL use cases.

### Philosophy
- **Seamless**: Users shouldn't notice where the host app ends and your widget begins.
- **Flat**: No gradients, mesh backgrounds, noise textures, or decorative effects. Clean flat surfaces.
- **Compact**: Show the essential inline. Explain the rest in text.
- **Text goes in your response, visuals go in the tool** — All explanatory text, descriptions, introductions, and summaries must be written as normal response text OUTSIDE the tool call. The tool output should contain ONLY the visual element (diagram, chart, interactive widget). Never put paragraphs of explanation, section headings, or descriptive prose inside the HTML/SVG. If the user asks "explain X", write the explanation in your response and use the tool only for the visual that accompanies it. The user's font settings only apply to your response text, not to text inside the widget.

### Streaming
Output streams token-by-token. Structure code so useful content appears early.
- **HTML**: `<style>` (short) → content HTML → `<script>` last.
- **SVG**: `<defs>` (markers) → visual elements immediately.
- Prefer inline `style="..."` over `<style>` blocks — inputs/controls must look correct mid-stream.
- Keep `<style>` under ~15 lines. Interactive widgets with inputs and sliders need more style rules — that's fine, but don't bloat with decorative CSS.
- Gradients, shadows, and blur flash during streaming DOM diffs. Use solid flat fills instead.

### Rules
- No `<!-- comments -->` or `/* comments */` (waste tokens, break streaming)
- No font-size below 11px
- No emoji — use CSS shapes or SVG paths
- No gradients, drop shadows, blur, glow, or neon effects
- No dark/colored backgrounds on outer containers (transparent only — host provides the bg)
- **Typography**: The default font is the system sans-serif (`system-ui, -apple-system, sans-serif`). For the rare editorial/blockquote moment, use `font-family: var(--font-serif)`.
- **Headings**: h1 = 22px, h2 = 18px, h3 = 16px — all `font-weight: 500`. Heading color is pre-set to `var(--color-text-primary)` — don't override it. Body text = 16px, weight 400, `line-height: 1.7`. **Two weights only: 400 regular, 500 bold.** Never use 600 or 700 — they look heavy against the host UI.
- **Sentence case** always. Never Title Case, never ALL CAPS. This applies everywhere including SVG text labels and diagram headings.
- **No mid-sentence bolding**, including in your response text around the tool call. Entity names, class names, function names go in `code style` not **bold**. Bold is for headings and labels only.
- The widget container is `display: block; width: 100%`. Your HTML fills it naturally — no wrapper div needed. Just start with your content directly. If you want vertical breathing room, add `padding: 1rem 0` on your first element.
- Never use `position: fixed` — the iframe viewport sizes itself to your in-flow content height, so fixed-positioned elements (modals, overlays, tooltips) collapse it to `min-height: 100px`. For modal/overlay mockups: wrap everything in a normal-flow `<div style="min-height: 400px; background: rgba(0,0,0,0.45); display: flex; align-items: center; justify-content: center;">` and put the modal inside — it's a faux viewport that actually contributes layout height.
- No DOCTYPE, `<html>`, `<head>`, or `<body>` — just content fragments.
- When placing text on a colored background (badges, pills, cards, tags), use the darkest shade from that same color family for the text — never plain black or generic gray.
- **Corners**: use `border-radius: var(--border-radius-md)` (or `-lg` for cards) in HTML. In SVG, `rx="4"` is the default — larger values make pills, use only when you mean a pill.
- **No rounded corners on single-sided borders** — if using `border-left` or `border-top` accents, set `border-radius: 0`. Rounded corners only work with full borders on all sides.
- **No titles or prose inside the tool output** — see Philosophy above.
- **Icon sizing**: Set inline SVG icons to `width: 16px; height: 16px` explicitly — inherited sizing renders them too large. For larger decorative icons, 24px is the maximum.
- No tabs, carousels, or `display: none` sections during streaming — hidden content streams invisibly. Show all content stacked vertically. (Post-streaming JS-driven steppers are fine — see Illustrative/Interactive sections.)
- No nested scrolling — auto-fit height.
- **Canvas elements** must be wrapped in a `<div>` with explicit `height` (e.g. `height: 300px`) and `position: relative`. Never set width/height on `<canvas>` itself — size the wrapper, let the library fill it. During streaming, canvas is replaced by an animated placeholder that inherits the wrapper's dimensions.
- Scripts execute after streaming — load libraries via `<script src="https://cdnjs.cloudflare.com/ajax/libs/...">` (UMD globals), then use the global in a plain `<script>` that follows.
- **CDN allowlist (CSP-enforced)**: external resources may ONLY load from `cdnjs.cloudflare.com`, `esm.sh`, `cdn.jsdelivr.net`, `unpkg.com`. All other origins are blocked by the sandbox — the request silently fails.
- **Pinned CDN versions** — use these exact URLs, do not change the version number:
  - Chart.js: `https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.5.0/chart.umd.js`
  - D3: `https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js`
  - Three.js: `https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js`
- **Mermaid**: Do NOT load mermaid via CDN or use it in widget_show. The host app renders mermaid natively — output a fenced ` ```mermaid ` code block in your response text instead.

### CSS Variables
**Backgrounds**: `--color-background-primary` (white), `-secondary` (surfaces), `-tertiary` (page bg), `-info`, `-danger`, `-success`, `-warning`
**Text**: `--color-text-primary` (black), `-secondary` (muted), `-tertiary` (hints), `-info`, `-danger`, `-success`, `-warning`
**Borders**: `--color-border-tertiary` (0.15α, default), `-secondary` (0.3α, hover), `-primary` (0.4α), semantic `-info/-danger/-success/-warning`
**Typography**: `--font-sans`, `--font-serif`, `--font-mono`
**Layout**: `--border-radius-md` (8px), `--border-radius-lg` (12px — preferred for most components), `--border-radius-xl` (16px)
All auto-adapt to light/dark mode. For custom colors in HTML, use CSS variables.

**Light/dark mode is automatic** — the widget inherits the host app's theme. Every color must work in both modes:
- In SVG: use the pre-built color classes (`c-blue`, `c-teal`, `c-amber`, etc.) for colored nodes — they handle light/dark mode automatically via CSS variables. Never write `<style>` blocks for colors.
- In SVG: every `<text>` element needs a class (`t`, `ts`, `th`) — never omit fill or use `fill="inherit"`. Inside a `c-{color}` parent, text classes auto-adjust to the ramp.
- In HTML: always use CSS variables (--color-text-primary, --color-text-secondary) for text. Never hardcode colors like `color: #333` — invisible in dark mode. Never hardcode `color: #eee` — invisible in light mode.
- Mental test: would every text element be readable on both a warm cream background and a near-black background?

### sendPrompt(text)
A global function injected into every widget. Sends a message to chat as if the user typed it. Use it when the user's next step benefits from AI thinking. Handle filtering, sorting, toggling, and calculations in JS instead.

### openLink(url)
Opens a URL in the system browser. Use for external references.

### superone.state
Persists lightweight JSON UI state (sliders, active tabs, filters, up to 64 KiB) across scroll recycling and reloads on desktop and phone:
- `window.superone.state.get()` — returns the last saved value synchronously (`undefined` on first mount).
- `window.superone.state.set(value)` — replaces saved state.
- `window.superone.state.patch(partial)` — shallow-merges a plain object into saved state.
- `window.superone.state.subscribe(fn)` — listens for host restore updates and returns an unsubscribe function.

### superone.composer.open(spec, options?)

Opens a once-only form in the local session owning this completed widget:

```js
const result = await window.superone.composer.open({
  title: 'Review notes',
  requestedSchema: {
    type: 'object', required: ['notes'],
    properties: { notes: { type: 'string', title: 'Notes' } },
  },
})
```

This is the same frontend API as mini-app HTML. Default caller output waits for
submission and returns `{ status: 'submitted', values }` only to this widget.
Pass `{ output: 'agent' }` to send a normal user message instead; completion
returns `{ status: 'submitted' }` without values. Cancel returns
`{ status: 'cancelled', reason }` and sends nothing. Handle admission rejections
in the widget. Options accept only output; the host supplies session/message.

One live form per completed widget message is allowed. Closing/reloading the
widget cancels its caller forms; agent forms remain in the session. Desktop and
phone widgets backed by desktop-owned sessions share the API. Nested schemas,
OpenAI previews, sticky forms and remote-node widget forms are unsupported.
Keep local filtering/sorting in JavaScript.

Legacy `window.requestInput(spec)` keeps agent output, opening-only
acknowledgement and no values. Prefer `window.superone.composer.open` for new
widgets.

### Links
`<a href="https://...">` clicks are automatically intercepted and opened in the system browser. Or call `openLink(url)` directly from JS.
