# Widgets (`widget_show`)

An agent draws HTML or SVG in the transcript with `widget_show`: explicit
`widget_code`, a saved template (`template` plus `data`), or a native block
(`@native/*`, see [inline-files-previewer.md](inline-files-previewer.md)).
Desktop and phone draw code widgets in a sandboxed iframe from one shared
srcdoc builder ([chat-core.md](../architecture/chat-core.md)).

## 1. What the model reads back

A successful `widget_code` call on a harness with `supportsShortWidgetResult`
(`packages/shared/src/harness/harness-capabilities.ts`: Claude and Codex) returns
only an acknowledgement:

```
Rendered widget "media_composer_redesign".
```

followed by the CDN allowlist warning when the code loads blocked URLs. One
generator writes both (`widgetShowShortContent`,
`packages/shared/src/generative-ui/widget-data.ts`). The title is JSON-quoted and
capped at 120 characters; the warning keeps the violation count, at most five
URLs of at most 160 characters and the number left out, so the reply stays far
below any harness's MCP result limit whatever the widget holds.

Every other call returns the render payload
`{ title, widget_code, width, height, isSVG, layout?, templateId?, reusable? }`:
template calls (their code is not in the input), `@native/*`, errors, and
harnesses without the capability (ACP, OpenCode, Cursor, DeepSeek), whose
reported input is not guaranteed complete. A harness opts in once its transcript
is shown to carry the complete call input.

SuperOne stores exactly what the model read; no mapper rewrites the result.

## 2. Who shortens

The runtime that owns the harness decides, at call time:

- **Desktop, local session**: `executeWidgetShowTool` shortens when the call is
  an explicit local call (`currentCallOwner() === null`) and the session's
  harness has the capability (`apps/desktop/src/main/generative-ui/widget-short-result.ts`). The stdio
  bridge has no session and never shortens.
- **Remote node session**: the desktop answers the Host Action in full; the
  node's `registerHostActionTools` shortens a successful `widget_code` reply for
  a capable harness, rebuilding the acknowledgement from the call's arguments
  (`apps/cli/src/session/host-action-mcp-core.ts`). An unknown harness keeps the
  full reply, and so does an older node: nothing is negotiated.

## 3. Drawing a widget

Desktop (`ToolBlockPresenter.tsx`) and phone (`PortableToolRow.tsx`) resolve a
`widget_show` call with `resolveWidgetCall(input, result, settled)`:

1. A result that carries a payload is drawn as it is: older transcripts,
   templates, harnesses that keep the full result.
2. Otherwise a complete input with a string `widget_code` and no `template` is
   built into the payload by the same `buildWidgetData` the host uses, so it
   renders byte for byte like the host's payload. A result is not required: an
   interrupted call is sealed as complete without one, and its widget was
   already on screen once the input was complete.
3. Otherwise, while the call runs, the desktop previews the partial input and the
   phone shows its generating row.

Errors and denials keep the ordinary tool row, and so does a call interrupted
while its input streamed. Codex MCP items reach the same branch as `tool_use`
/ `tool_result` blocks translated by `codex-content.ts`: their `arguments`
become the input (a string is kept as it is) and `result.isError` the error.

For a remote desktop session, a widget input or result over the 32 KiB
transcript fragment limit carries the tool call ID, body length and digest.
When a live widget call and its window reference arrive together, the desktop
matches the body length and digest and inserts the received body into the row
before rendering. Later reads use memory or IndexedDB, scoped to the node,
session, message, call and digest. On a miss it reads consecutive
`session.toolChunk` pages and verifies the complete body before rendering.
The node derives these references when reading history, including older stored turns.
A restored body is held by its version, not by the row object, so the new row
each live delta delivers renders it at once; until the first read settles the
row shows a loading line, and only a failed read shows the omission notice.
A call whose oversized input is still streaming has no stable version yet, and
travels as its running header without the input.

A drawn widget is framed like an MCP App View (`EmbeddedToolView`): a pinned
header with the widget glyph before the title, the save actions, and a trailing
chevron. The title or the chevron folds the widget into a tool row and back;
`EmbeddedToolBody` keeps the frame mounted while folded, so the widget keeps its
state.

### Sandbox CSP, streaming shell, state bridge, and mobile frame pool

- **Strict CSP**: `buildWidgetSrcdoc` and `buildWidgetStreamShellSrcdoc` stamp a
  `Content-Security-Policy` `<meta>` (`default-src 'none'`, `connect-src 'none'`,
  `img-src data: blob:`, scripts/styles limited to `CDN_ALLOWED_HOSTS` plus
  `'unsafe-inline'`). Saved templates may opt into extra origins via
  `allowedOrigins` in `template.json`. Runtime `securitypolicyviolation` events
  and statically stripped external resources report back via
  `widget-csp-violation` and surface a shield control in the widget header;
  hovering or clicking the shield opens a popover where the user can allow (or
  later revoke) specific blocked origins for that widget instance, reloading the
  frame with the updated CSP and persisted state.
- **Persistent streaming sandbox**: on desktop, a widget that starts streaming
  mounts a single sandboxed streaming-shell iframe (`buildWidgetStreamShellSrcdoc`)
  that receives sanitized `widget-stream-patch` diffs and activates once via
  `widget-stream-finalize` (falling back to full `srcdoc` only for full-document
  HTML or `document.write`), eliminating Shadow DOM injection and frame reload
  flicker.
- **Persisted widget state**: `window.superone.state` (`get`/`set`/`patch`/
  `subscribe`) stores JSON state up to 64 KiB in `TranscriptStateProvider`
  keyed by `toolUseId`, surviving virtual-list unmounts without reloading active
  frames.
- **Mobile offscreen LRU pool**: `PortableWidgetBlock` registers with
  `mobileWidgetFramePool` (default cap 4 active frames) and suspends offscreen
  frames by eviction priority (static → persisted state → stateful script) while
  locking container height and restoring automatically on scroll-back or tap.
- **Declarative native views (`@native/ui/view`)**: renders composable layouts,
  KPI metrics, badges, sortable/searchable tables, lightweight SVG charts, and
  interactive sliders/toggles/selects/tabs/buttons natively in `@superone/chat-view`
  without an iframe, using a safe expression evaluator (`{{ expr }}`) and
  `TranscriptStateProvider`-backed state that survives streaming updates without
  control snap-back.
- **User-launched task suggestions (`@native/ui/task-suggestion`) and Bot Home explicit publishing**:
  - In ordinary sessions, `widget_show({ template: '@native/ui/task-suggestion', data: { title, tldr, prompt, cwd? } })` issues a host-generated UUID `taskId` (without `homeBound` or `botId`) and renders the ordinary `SuggestedTaskToolBlock` / `SuggestedTaskCard` with the agent/settings picker and independent `session.launchSuggestedTask` flow, preserving historical `session_suggest_task` transcript rows alongside it.
  - Bot Home sessions omit and reject `widget_show` and `session_suggest_task`, publishing widgets, saved templates (resolved and validated through the shared `bot-home-post-prep.ts` path), native cards, and verified MCP App views explicitly through `bot_home_post` or `ctx.home.post` (automatic turn-end media galleries are disabled in Bot Home while ordinary sessions remain unchanged).
  - Only host-bound Bot Home suggestion cards (`homeBound: true`, backed by host-generated `suggestionId` rows inserted atomically with the Home entry in `bot_home_suggestions`) render `BotTaskSuggestionCard` and launch a Bot-managed Home request via `bot.home.launchSuggestion`; rendering, reload, or replay never auto-launches.

A subagent's card stays a summary on desktop and phone: a widget call in it is a
`WidgetToolRow` ("Widget Generated" and the title), Claude and Codex alike. The
desktop's subagent full view draws the widget; the phone has no full view.

The phone keeps a `widget_show` call's whole input (`shouldKeepRemoteToolInput`),
so with the short result the code reaches the phone once per call. A phone build
older than render-from-input cannot draw these widgets; a chat-view release that
changes what a widget is drawn from ships to phones before the hosts depend on it.

## 4. Templates

"Save as template" stores the widget's own source. `stripInjectedWidgetData`
removes the leading data preludes `injectWidgetData` wrote, accepting a prelude
only when `injectWidgetData` rebuilds it byte for byte from its parsed record;
any other script stays. `saveTemplate` and the template reader both apply it, so
a template saved with a prelude renders with its current data. Templates stay
on the desktop that stored them. A CLI node serving a phone has no
`widget.saveTemplate` handler.

## 5. Alternatives not taken

| Alternative | Why not |
|---|---|
| Host-private payload in the result `_meta` | Claude drops a subagent's whole `tool_use_result` when `_meta` exceeds 8 KiB, and Codex keeps `meta` only while the serialized result stays under 1 MiB. |
| Mappers rewrite the stored result into the payload | SuperOne's transcript would no longer match what the model read. |
| Desktop rebuilds the payload for the phone at send time | Every send path would need it, the live path would need an input lookup, and a chat-view update replaces it. |
