/**
 * The `widget_show` prompt text, in one place. The desktop registers the tool
 * in-process, lists it for Host Actions, and ships a hand-maintained copy to
 * remote nodes; a description edited in one of those left the others on the
 * older contract with nothing failing. All three import this string.
 */
export const WIDGET_SHOW_DESCRIPTION =
  'Render SVG, diagrams, charts, interactive HTML, or call a SuperOne native template (Native Actions or Native UI). '
  + 'Pass widget_code for new content, or template + data to reuse a saved template or call a @native/* template. '
  + 'Native Actions (e.g. @native/action/add-to-gallery) append images and/or videos you produced yourself to an ordinary (non-bot) session\'s turn-end media gallery instead of rendering an inline card — call widget_list_templates for the list. '
  + 'Native UI renders an inline SuperOne surface at the call site: prefer @native/ui/media-gallery (with data.items) for images, videos, and/or audio with optional per-item notes, @native/ui/before-after (with data.before and data.after) for an interactive before/after image comparison slider (UI diffs, image edits), @native/ui/files-previewer (with data.files) for general files (code, PDFs, Markdown, notebooks, Office, 3D models, or mixed artifacts), and @native/ui/view (with data.children + optional data.state) for declarative native KPIs, option cards, interactive sliders/toggles/tabs, sortable tables, and lightweight charts without writing HTML. '
  + 'Before the first new widget in a session, load the relevant design modules with read_manual({ domain: "widget", modules: [...] }).'

/**
 * Schemaless object arguments. An untyped MCP proxy often sends these as a
 * JSON-encoded string; the schema says that is the wrong shape.
 */
export const WIDGET_JSON_OBJECT_ARGUMENT = 'Pass a JSON object, not a JSON-encoded string.'

/** The `widget_show.layout` / `widget_save.layout` parameter, shared by every registration. */
export const WIDGET_LAYOUT_DESCRIPTION =
  'How an HTML widget adapts to a narrow screen such as a phone. '
  + '"fluid" (default) reflows to the available width. '
  + '"fixed" lays the widget out at 680px and scales it down as a whole, keeping its proportions — '
  + 'use it for UI mockups, where the layout itself is what the user is reviewing.'

export const WIDGET_SAVE_DESCRIPTION =
  'Save a widget as a reusable template so it can be re-rendered later with widget_show({ template, data }). '
  + 'Only call this when the user asks to keep a widget, or asks to change one that is already saved — '
  + 'saving writes a file into their project, so it is their decision, not yours. '
  + 'To edit a saved template, pass its existing id: read the file, change it, and save it back under the same id.'
