## Native UI

Every other module teaches you to *author* a visual. This one is the opposite: SuperOne renders one
of its own surfaces and you supply only the data. You write no HTML, no CSS, no layout.

Reach for this whenever the thing you want to show is **media you produced** — images or video from a
provider, a script, or adapter code you just wrote — or **several files the user should look at one
after another** — rather than a layout you designed.

### Why not just build it in widget_code

A hand-built `<img>` grid is a picture of a gallery. The native one *is* the gallery, and carries
affordances a frame cannot reach:

- full-resolution viewer on click
- download, and drag straight out to Finder / Explorer
- the turn-end gallery grouping, so several generations in one turn collect into one strip
- correct behaviour on rescale, theme switch, and rerender — for free, and it stays correct as the
  host evolves

A widget cannot implement any of these, because they live outside the frame.

### Templates

Native templates fall into two categories:

#### Native Actions

| Template | Use for |
|---|---|
| `@native/action/add-to-gallery` | Append generated or fetched **images and/or videos** to an ordinary session's turn-end media gallery (not an inline card; not shown automatically in Bot chats) |

#### Native UI

| Template | Use for |
|---|---|
| `@native/ui/media-gallery` | **Prefer for images, videos, and audio** — render an inline media showcase / carousel at the call site with lightbox/players and an optional per-item `note` caption |
| `@native/ui/before-after` | **Before/after image comparison** — render an interactive draggable slider comparing an older image against a newer one (ideal for UI diffs, image generation iterations, and visual edits) |
| `@native/ui/files-previewer` | **General file previewer** — render an inline carousel for code, PDFs, Markdown, notebooks, Office files, 3D models, or mixed code+docs+screenshots, each with a note |
| `@native/ui/view` | **Declarative native interactive UI** — render KPIs, comparison cards, interactive sliders/toggles/selects/tabs with live `{{ expr }}` formulas, sortable/searchable tables, and bar/line/pie charts natively on desktop and phone with zero iframe overhead |
| `@native/ui/task-suggestion` | **User-launched task suggestion card** — present a proposed follow-up task with `data: { title, tldr, prompt, cwd? }` that runs only when the user clicks to launch it |

Call `widget_list_templates` for each one's exact `data` shape — that list is generated from the
running build, so it is authoritative and this page is not.

### Shape of a Native Action (`@native/action/add-to-gallery`)

```js
widget_show({
  title: 'seedream results',
  template: '@native/action/add-to-gallery',
  data: {
    images: [
      { base64: '<raw bytes you fetched>', mediaType: 'image/png' },
      { path: '/abs/path/already-on-disk.png' },
    ],
    videos: [
      { path: '/abs/path/clip.mp4' },
    ],
    prompt: 'a cat on a bike',
    params: { provider: 'my-provider', model: 'seedream-4' },
  },
})
```

You may pass `images`, `videos`, or both in one call. Each entry is either `{ path }` for a file that already exists, or `{ base64, mediaType }` for bytes
you are holding. The host writes the bytes to disk, generates thumbnails, and returns items
indistinguishable from a built-in generation. `prompt` and `params` are optional captions shown on
the card.

### Shape of a Native UI (`@native/ui/media-gallery`)

```js
widget_show({
  title: 'campaign assets',
  template: '@native/ui/media-gallery',
  data: {
    items: [
      { path: 'renders/hero.png', note: 'Final hero shot at 16:9' },
      { base64: '<raw bytes you fetched>', mediaType: 'video/mp4', note: 'Intro animation' },
      { path: 'audio/voiceover.mp3', note: 'Opening narration' },
    ],
  },
})
```

Prefer `@native/ui/media-gallery` whenever you are showing multiple **images, videos, and/or audio** files. Each entry in `data.items` is `{ path, note? }` or `{ base64, mediaType, note? }`, rendered in exact input order with optional per-item `note` captions underneath.

### Shape of a Native UI (`@native/ui/before-after`)

```js
widget_show({
  title: 'header_redesign',
  template: '@native/ui/before-after',
  data: {
    before: { path: 'captures/header-old.png', label: 'Before' },
    after: { path: 'captures/header-new.png', label: 'After' },
    note: 'Reduced header height by 12px and aligned action buttons.',
    initialPosition: 50,
  },
})
```

Use `@native/ui/before-after` when comparing two versions of the same image — such as UI layout changes, theme/style updates, or image generation edits. Both `before` and `after` accept `{ path, label? }` (absolute or relative to your working directory) or `{ base64, mediaType, label? }`. `note` and `initialPosition` (`0`–`100`, default `50`) are optional.

### Shape of a Native UI (`@native/ui/files-previewer`)

```js
widget_show({
  title: 'changed_files',
  template: '@native/ui/files-previewer',
  data: {
    files: [
      { path: 'docs/design/architecture.png', note: 'Three layers; arrows are IPC direction' },
      { path: 'src/renderer/components/chat/FilesPreviewer.tsx', note: 'New block entry point' },
      { path: '/abs/path/reports/q3-summary.pdf' },
    ],
  },
})
```

`path` is relative to your working directory or absolute; `note` is optional plain text shown under
the file. Anything the activity panel can preview works: images, PDF, video, audio, Markdown,
notebooks, source and text. The host checks every path before answering — a file that does not
exist stays in the carousel as a "not found" row so the user sees what you meant. Up to 50 files
per call. For a single image, plain `![](<path>)` in your reply is lighter.

### Shape of a Native UI (`@native/ui/view`)

```js
widget_show({
  title: 'compound_interest_calculator',
  template: '@native/ui/view',
  data: {
    state: { principal: 10000, rate: 7, years: 20 },
    children: [
      {
        type: 'grid',
        children: [
          { type: 'metric', label: 'Principal', value: '{{ formatCurrency(principal) }}' },
          { type: 'metric', label: 'Future value', value: '{{ formatCurrency(principal * pow(1 + rate / 100, years)) }}', tone: 'success' },
        ],
      },
      { type: 'slider', label: 'Years', bind: 'years', min: 1, max: 40, step: 1, unit: ' yrs' },
      { type: 'slider', label: 'Annual return', bind: 'rate', min: 1, max: 15, step: 0.5, unit: '%' },
      {
        type: 'chart',
        chartType: 'bar',
        unit: '$',
        data: [
          { label: '5y', value: '{{ round(principal * pow(1 + rate / 100, 5)) }}' },
          { label: '10y', value: '{{ round(principal * pow(1 + rate / 100, 10)) }}' },
          { label: '20y', value: '{{ round(principal * pow(1 + rate / 100, years)) }}', tone: 'success' },
        ],
      },
    ],
  },
})
```

Supported node types:
- Layout: `stack`, `row`, `grid`, `card` (`title?`, `subtitle?`, `badge?`, `featured?`)
- Display: `text` (`variant`: `title|heading|body|muted|mono`), `metric` (`label`, `value`, `delta?`, `tone?`), `badge` (`label`, `tone?`), `divider`, `table` (`columns`, `rows`, `sortable?`, `searchable?`), `chart` (`chartType`: `bar|line|pie`, `data`, `height?`, `unit?`)
- Controls: `slider`, `toggle`, `select`, `tabs`, `button` (`action`: `sendPrompt` | `openLink` | `setState`)
- Live expressions inside `{{ ... }}` support arithmetic, comparisons, ternaries, and safe helpers (`round`, `floor`, `ceil`, `abs`, `min`, `max`, `pow`, `clamp`, `if`, `formatNumber`, `formatCurrency`, `formatPercent`).

### What you will see

**The tool row disappears.** A native gallery call is not narrated as "widget_show ran" — the
gallery itself takes its place in the transcript, exactly as it does for `media_generate_image`. The
files previewer renders as a card where the call sits. Either way the result is the UI.

If the call fails (a path that does not exist, an entry with neither `path` nor `base64`), the row
stays and reports the reason. Those errors are yours to fix — read the message and re-call.

### When NOT to use this

- You are laying out data, explaining something, or designing an interface → use `mockup`,
  `interactive`, `chart`, `diagram`, or `art`.
- You want to *style* images inside a larger composition you are designing → that is a normal widget.
- You want to show a single image inline in prose → plain markdown is lighter.

The test is simple: if you would otherwise write markup to arrange generated media, use a native
template. If you would write markup to express an idea, use the design modules.
