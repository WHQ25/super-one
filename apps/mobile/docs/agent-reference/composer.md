# Mobile composer, todos, and additional directories

Pairing: scan or paste a `superone://pair?…` QR (shows a 6-digit code to confirm on desktop) or paste JSON `{ "relayUrl", "secret" }`. Connecting opens the first project's new-session landing directly; the workspace drawer is the way to any other project or session. Device ID, pairings, and chat `viewState` persist in AES-256 MMKV; its encryption key lives in platform SecureStore.

The native shell also owns project Git/worktree status, remote file browsing,
provider/model selection, slash/mention overlays, and the IME-safe composer.
Suggested Task cards open a native launch sheet before creating a session. It
always launches inside the source session's execution environment: the paired
desktop, another desktop, or a headless node. Routed calls keep that captured
owner while the user chooses settings; client payloads cannot retarget the task.
The sheet
reads the same host profiles and initial settings as the desktop card through
`session.suggestedTaskLaunchOptions`. Its launch row is the composer's model
menu: model, that model's effort, Fast, and provider, then permission and
sandbox. A Claude credential that remaps models hides effort, as on desktop.
Edits stay local until the user taps Launch. Switching agents uses
the target defaults, and switching back restores the source settings. The final
leased `session.launchSuggestedTask` sends only the card id and run settings to
the captured source session; the host owns its prompt, directory and worktree.
When the host reports a removed session worktree, `ChatScreen` replaces the
composer, todos, and pending input surfaces with a read-only notice and dismisses
the keyboard. The native editor stays mounted with its draft so switching to a
writable session restores the input without remounting it.
**Composer surfaces are mutually exclusive, not stacked.** `ChatComposer` renders
exactly one overlay above the input: `overlay` when a command owns the slot,
otherwise the slash and mention lists. `MobileApp` picks it by priority from the
panels a command opened — `/mcp`, `/workflows` — which also close each other, so
the chain only settles ties. A command's output and the pending question are not
native panels: the chat document draws them in its bottom dock, directly above
the composer (see [transcript](transcript.md)); opening `/mcp` or `/workflows`
still dismisses the output. Stacking them is how a command list
came to be painted under the panel that command had just opened.

**Menus are a same-window portal, never RN `Modal`** (`ui/menu-host.tsx`): a native
Modal dismissed the editor keyboard on Android. Non-primary overlay controls share a
row instead of taking a 44 pt row of their own: dismiss is drawn at 28 pt with
`hitSlop` (still a 44 pt target), retry sits beside the error message; mention paging auto-loads within 48 px of
the end rather than offering a Load more row (`ui/composer-suggestions.tsx`).
Phone layout: status row above a bordered input, Return inserts a newline.
With the keyboard down, voice and Send share the input's right edge, voice first.
A draft that wraps past one line while Stop is outside the box moves that
delivery cluster under Stop, so the text keeps the column; one line leaves Send
inside. A tapped Stop turns into a busy dashed ring (`ui/stop-button.tsx`) until
the host answers the stop (`ChatRuntime.interrupting`), which it does once the turn has stopped. With the keyboard up, both stay together on the upper action row;
attachment/slash/mention actions scroll horizontally on narrow phones. Send
stays hidden for an empty draft without attachments. During a call in the voice view, the compact bottom voice
Composer replaces the text surface while retaining its mounted draft editor;
pending native decisions have priority. The top-right session menu switches between
voice and backing Codex histories. Outside the live voice view, a circular audio-driven
waveform replaces the disabled start icon in every text composer and returns to
the owning voice session; other chat sessions do not stack an extra voice row.
Acknowledged connection plays the bundled desktop cue through the native call
player. UI hangup paints the stopping state before native cleanup, while
background still releases capture immediately. Phone playback uses the distance sensor to switch
between receiver and speaker, blanking the screen near the ear and restoring it
when moved away. The voice row shares the text composer's inset and rounded border,
with microphone mute on the left and hangup on the right. Connecting/stopping use
text only; active calls fill the middle with thin Ultrathink rainbow waves and no
visible listening label. Native WebRTC capture and decoded playback levels drive
their amplitude, with silence returning to a flat line. Playback volume uses
the phone's system controls; history navigation lives in the session menu. See [mobile voice](../../../../docs/features/mobile-codex-realtime-voice.md). Tablet
(`shouldUseTabletComposer`): the desktop editor card with its toolbar inside, Return
submits (`submitBehavior` in `screens/chat-composer.tsx`).

Long-press Send to open the scheduled-send panel. An armed schedule keeps the
draft editable and replaces the leading session-list glyph with a clock. The
desktop owns delivery, so it must stay online. Quota-recovery offers appear as
small cards after the latest turn inside the scrolling chat, with accept and
dismiss actions. Accepting hides the offer and exposes the schedule through the
yellow composer clock. Its panel shows the send time and a labelled message preview,
with Edit and Cancel actions while armed. Edit changes only the time; message edits
stay in the composer. Cancelling returns the open panel to the date/time setup.
`scheduled_send_changed` arrives through the phone's
workspace notices; session/reconnect reads use `session.scheduledSend.get`.

**Deliberately not built.** Hardware-keyboard navigation of the suggestion lists:
the native editor emits only `onDocumentChange` / `onContentHeightChange` /
`onSubmit`, so it would need a Swift/Kotlin key bridge first. A `/workflow`
launcher: `/workflow` writes itself into the draft as on desktop; `/workflows` is a
runs list derived from the transcript (`workflow-runs.ts`), offered to ACP only
(`slash-catalog.ts`).

**Native editor contract** (`modules/mention-editor`, `ui/native-composer-input.tsx`).
Native owns typing, IME composition and the caret; JS never mirrors a controlled
value. JS edits are commands carrying the last seen `eventCount`, and native rejects
a stale count or an active composition (the snapshot reports the `rejection`). A
chip is one UTF-16 object position (U+FFFC) holding kind, value and display name.
Copy/cut expand chips to plain text. System text paste of more than three lines (line
breaks at its ends ignored) or at least 500 UTF-16 units creates an inline Paste Chip, matching desktop's
`isComposerPasteChip`; typing, IME input and shorter paste stay text, and so does a
paste that is one lone http(s) URL however long (native `PasteChip.accepts` / `isPasteChip`
mirror `isSingleWebLink`; `native-web-link-paste.test.ts` checks both patterns). Paste tokens carry the full text as `value`, occupy one native
position, and use the desktop's 40-code-point summary and generated FileText icon.
Paste chrome (no fill, muted label/icon, em spacing and baseline) is extracted from
desktop `MentionChipContent` and `mention-chip.css` by `generate-mention-artwork.ts`;
native receives those metrics as `pasteChrome`. The full 40-code-point summary wraps
on narrow editors instead of getting a second truncation.
Tapping a paste opens the centered `PasteChipEditorDialog` to copy, edit/save or expand it to plain
text. A save waits for the native snapshot to acknowledge the exact replacement;
stale/composing edits retain the popup draft. Its top toolbar, unframed text area,
typography and window dimensions use `@superone/ui/lib/chat/paste-chip-presentation`,
also used by desktop `PasteTextDialog` / `PasteChipPreview`. The native dialog uses
the same-window menu host and shrinks above the keyboard without dismissing edits.
Tapping a chip emits `onMentionPress` (kind, value, offset, frame in the editor) and
is withheld from the text view, so neither caret nor keyboard moves under the card
it opens; `isMentionTokenKind` is the shared list of mention kinds, and native
snapshots additionally accept `paste`. The document serialises to desktop tags only when the draft is captured for
send (`composer-draft-state.ts`). `composer-message-content.ts` captures explicit
`isPaste: true/false` blocks, reused by the optimistic bubble, staged first turn,
queued turn and host request. Message editing and remote drafts preserve paste
identity. The plain `TextInput` fallback flattens to text,
so the two editors send different payloads — tests assert the sent payload on both;
it sends flattened pastes with `isPaste: false`, matching what it displays.
Native paste interception needs a rebuilt client, not just an OTA JavaScript update.

**Prompt keyword styling.** The native editor paints the harness's
`promptKeywords` using shared matching, palettes and shimmer timing. Claude's
`ultrathink` uses rainbow letters and `ultracode` uses purple, both in pixel
capitals; the draft and sent text retain their original case. A derived Tiny5
font is bundled by the module on both platforms (SIL OFL in `fonts/`). Rebuild
it from the desktop subset with `python3 build-font.py` in the module's
`scripts/` directory (requires fontTools with WOFF2 support).
JS supplies UTF-16 letter offsets tied to `eventCount`; native ignores stale
or composing drafts, preserves selection and pauses painting during IME input.
Shimmer runs natively, stops when detached, and becomes static for Reduce Motion
or an inactive app. The plain TextInput fallback has no keyword styling.
Preview light/dark, editable keyword drafts and capability exclusions on the
`Composer modes` page. Font/module changes require a rebuilt native client.

**Web link styling.** Every bare `http(s)://` URL in the draft (`findWebLinks`, shared
with the sent bubble) is drawn as desktop draws it: the `.web-link` colour, alpha
and underline (none at rest; native has no hover) from desktop `chat-md.css`, with the site favicon in front at the size, gap
and baseline of chat-view's `LinkFavicon` — all extracted into `webLinkChrome` by
`generate-mention-artwork.ts`, which also renders the muted lucide `Globe` fallback
(`web-link`). Purely visual: no character is inserted, offsets and serialization are
unchanged, and a tap places the caret as on text. JS sends `links` (`composer-web-links.ts`)
tied to `eventCount` like keywords; native holds one that arrives during composition and
applies it once the composition ends. A keyword inside a URL keeps its keyword style.
Favicons come from the paired desktop's `environment.favicon` RPC through the RN-side
origin+scheme cache in `link-favicons.ts` (shared with the chat WebView port; null answers
are kept, failed requests retried), asked only after the draft rests for 400 ms
(`ui/use-link-favicons.ts`), and reach native as `favicon:<origin>` artwork rows. SVG or
missing favicons keep the globe; the desktop's monochrome re-tint is not reproduced.
iOS builds its own TextKit 1 stack: `WebLinkLayoutManager` lays the URL's first letter
out as a whitespace control glyph as wide as icon + gap + letter, then draws the icon and
the letter into it. Android puts a `ReplacementSpan` on that letter and a colour/underline
span on the rest. Preview: `Chip editor` page, “Load links draft” (offline resolver).

**Explicit Send prepares the editor first** (`navigation/use-composer-send.ts`): it
awaits native `prepareSubmit` (iOS ends marked text, Android clears composition and
restarts input), which answers with the authoritative draft under a submission id;
only then is the draft captured. A 3 s timeout or native error keeps the draft and
surfaces the error; a session change or unmount cancels. The capability is
`supportsPrepareSubmit` in the snapshot — an older native client sends its settled
visible draft unless the last edit was rejected. Optional session metadata
(`refreshRuntimeCatalog`) runs after restore and must never hold the
`SessionTransition` lock, which makes `send()` bail; Send is disabled only while
the conversation actually loads (`loadingConversation`).

**Icon and harness artwork is generated from desktop sources, never hand-maintained**:
`bun --filter @superone/mobile generate:icons` writes `src/ui/*.generated.json`
(file icons, harness scenes, permission modes, mention artwork, provider brands);
`check:icons` fails on drift. Marks whose SVG depends on filters (Antigravity)
are Chromium PNGs next to those files. `react-native-svg` does not reproduce
`feGaussianBlur`, so a raw copy of the desktop SVG paints a different logo.

**The session's todos have exactly one surface**: `ui/todo-panel.tsx`, a strip
between the transcript and the composer, matching the desktop's
`TodoPopup`. When every row is completed the strip stays for 3 seconds, then
the phone clears `runtime.session.todos` the way desktop clears its store, so
a finished plan leaves on its own and a later one can open the strip again.
The chat WebView used to paint a second copy at the top of the
transcript; it was removed along with the `todos` field on `ReductionProjection`,
because the same `runtime.session.todos` fed both and a six-item plan was drawn
twice on a phone screen. Collapsed it is one line — `Todos (n/m)` beside a glyph
that breathes while a todo runs. The glyph, not the count: desktop pulses the
text, but at phone size a fading number reads as the number being unreliable.
Expanded it scrolls inside 140 pt rather than pushing the composer
off screen, and keeps the running row centred as the agent walks the list. Rows
carry `#id`, the active form while running, an owner, and a blocker badge built
from **both** directions of the dependency graph (`blockedBy` plus the inverted
`blocks` edges — reading one side drops half the gates). Row shaping is pure and
lives in `todo-panel-state.ts`; the component only paints. The phone gets a
full-bleed strip between two hairlines and a tablet gets the desktop's inset
card, off the same `shouldUseTabletComposer` gate the composer uses. Neither is
filled — see the rule below.

**Additional working directories are a page, not a composer panel.** `/add-dir`
and the status row's folder chip both open the `add-dir` route
(`screens/add-dir-screen.tsx`);
`/mcp`'s rule applies — the command clears its own line rather than being left in
the draft. It is a **route** and not a width branch on purpose: `add-dir` is in
`DETAIL_SCREENS`, so a tall tablet keeps the session list beside it and the page
reads as a detail panel, while a phone — portrait or landscape — gets a full
screen, the deal `worktree` and `branch` already have.

Two steps: the overview says what the session already has and ends in two
side-by-side buttons — Add to project / Add to session — and picking one opens
**Add Project's local-folder browser**, which is shared rather than
reimplemented. The scope is a pair of buttons rather than list rows because it
is the action the page exists for and must not be something to scroll past, and
**session is the accented one** — the folder being reached for is usually wanted
for the conversation in progress, while adding to the project is the deliberate,
durable choice.
`ui/browse-page.tsx` is that browser (field + grouped list + loading/empty/busy
chrome, extracted from `AddProjectScreen`, which now renders through it), over
`@superone/shared/path-browse`: the field *is* the path, everything before the
last separator is the directory to list and what follows fuzzy-filters it, so a
typed path, a tapped row and a pasted absolute path are one gesture. A **null
`placeholder` drops the field entirely**, which is how Add Project's source step
renders: three rows to tap is not something to type at, and a field there raised
the keyboard over most of the list. The version this replaced had breadcrumbs,
its own search box and `..` buttons — three worse
ways of saying the same thing. Both pages commit from the **header's confirm
slot**, and both resolve the target with `resolveBrowsePath`; the difference is
that Add Project may create a missing folder while `add-dir` gates its confirm
on `resolved.exists`, because the host only accepts a directory that is there.
Back walks out of browsing before it leaves the page (`additionalDirs.canGoBack`),
the way Add Project walks its own steps.

What the session already has is reported by `AdditionalDirsChip`, which sits on
the **outer right edge of the composer's status row** — a folder glyph and a
count, with the names and full paths one tap away in its popover, because that
row is already spending its width on a model name. Outermost because it is the
only chip in that group that comes and goes: anywhere else, its arrival shifts
the two beside it. It is a launch-time readout like the chip row it replaced: the
caller empties both lists once the session is running rather than the chip
learning what a session is, and it hides at zero, so `/add-dir` is the entry
point until there is one. It reports **both scopes** — its predecessor showed
only `workspaceDirs`, so a folder added to the *session* on the landing appeared
nowhere and read as a failed write.

**The chat column is one background; every boundary in it is a border.** Header,
transcript, todo strip, status row and the input all sit on `colors.background`,
and the input's edge is `borderWidth` + `colors.border` with **no fill** — the
same treatment desktop gives `ChatInput` and `TodoPopup`, both of which are
`border border-border` with no `bg-` class. Filling any one of them (a `surface`
input pill, a `surface` todo strip) turns the column into stacked planes and the
filled element reads as a panel dropped on top of the chat rather than part of
it.

The transcript is the other half of that background and it is **not** brand
tinted, which is a mobile-only divergence from desktop. `--background` resolves
through `oklch(0.975 0.002 var(--brand-hue))`, so on desktop the whole window
shifts hue together and nothing seams. Here the RN shell paints from the two
precomputed neutral palettes in `theme/tokens.generated.ts` and cannot follow the
harness, so a tinted document background put a measurable edge where the WebView
met the header — `#f8f6f6` against `#f6f7f8` at Claude's hue. `chat-view`'s
`theme.css` pins `--background-h: 240` for that reason; `--brand-hue` still
drives every accent in the transcript, and dark mode is chroma 0 either way.
Check this with pixels, not eyes: 2/255 on one channel is invisible in isolation
and obvious as a seam.

**The status row is two anchored groups, not one line.** Left, scrolling: the
model / effort chip and the permission mode — what the next turn will *do*, read
from the same edge as the message above it. Right, fixed: context ring, sandbox,
additional folders — what the session currently *is*, against the side the send
button is on. `flex: 1` on the left group's `ScrollView` is what pins the right
group; it holds whether the left is one chip or three, and a 60-character model
name scrolls under a clipped permission chip rather than pushing a readout off
the screen. The tablet card gets the same split between its attach and send
buttons. Adding a chip means choosing a group, not appending to the row.

**The status chips have no disclosure arrows.** Model and permission dropped
theirs for the width; what says a chip opens a menu — and that its menu is the
one showing — is `chipTriggerBackground` in `ui/chip-metrics.ts`, which lights
the chip while `pressed || open`. Every menu chip in the row uses it, so a new
one inherits the affordance instead of reintroducing a chevron.

Both scopes are editable, matching the desktop popup's PROJECT / SESSION groups.
Project writes go to `setProjectExtraDirs` and reach a live session because
`resolveEffectiveDirs` recomputes the set every turn. Session writes go to
`session.patchSettings` — except before the session exists, where the
landing holds them and hands them to `session.create`, the way the desktop's
draft session does. Nothing in the protocol asks for a session's own folders, so
they are read off the raw event batch (`additional-dirs-events.ts`): from
`additional_dirs_changed` when it names *this* session, and from `init_ready`'s
effective set minus the project's, which is the only moment the host volunteers
them. `/add-dir` is injected from a single capability gate
(`harnessSupportsAdditionalDirs`) rather than copied into each harness catalog —
the desktop's rule for `/side` and `/goal` too.
New Claude sessions may stay local, reuse an existing worktree, or
create branch/attach/detach worktrees; validate the selection before `session.create`.
Structured collaboration confirms must send `sessionAgentLaunchesJson` through
`session.respondPermission` `formAnswers` so handoff launches retain their server-owned mode.
Route every user-triggered RPC or fire-and-forget transport command through
`runUiAction` unless the called function already catches and surfaces its own errors.
It must catch both synchronous throws and rejected promises; never
discard either with a bare `void` from a press or submit handler.

## Declarative session forms

`permission_request.requestKind: 'input_request'` renders native
`InputRequestComposer` in the composer slot. The editor remains mounted but
hidden with its separate draft. Existing permissions/plans use sheets; questions
are the chat document's dock card, which takes the composer slot the same way
(see [transcript](transcript.md)). Priority is real permissions, questions, agent forms,
plan, then app/widget forms. Values, step and picked files survive preemption
and session navigation.

Free text starts at one row, grows to 144 points, then scrolls. Native Return
inserts a newline; Submit is explicit. The keyboard-aware shell scrolls the body
and keeps actions visible. Pending/disconnected forms cannot submit. Directory
fields explain the unsupported phone capability and offer cancellation.

Caller output sends `formAnswers` through an acknowledged `session.respondPermission`;
a false/missing acknowledgement retains the form. Agent output uses normal
`session.send` with captured `inputRequest` values, current model/effort settings
and a stable message id. Invalid values restore the form; transport retry sends
the same values/id; permanently settled requests have no resend action. The
unrelated chat draft stays intact.

`pickInputRequestFile` uses the native document picker and bound relay upload.
The host chooses staging and validates request/field ownership and file types.
Cancellation changes nothing; upload errors are visible and retryable. Transfers
retain existing size limits and LAN/relay behavior. This surface addresses
desktop-owned local sessions; phone/node forms and file picking are unsupported.

Widget HTML shares the mini-app frontend API:
`window.superone.composer.open(spec, { output? })`. Default caller output waits
for values or neutral cancellation. Agent output waits for completion but
returns no values; legacy `requestInput(spec)` still acknowledges opening with
agent output. Mini-app WebViews on the phone are separate future work.

`composerOpen` bridges a short `composer.open` RPC. Completion uses
`composer_settled`, pushed only to the opening device and consumed by
`WidgetComposerClient` before reduction. Native `composerSettled` replies route
to the opening view/local id; values never enter transcript state. Human input
has no timer. Reconnect reads `composer.outcome` once per waiting form, without
polling. Disconnect preserves forms; view teardown releases caller forms and
keeps agent forms. Offline releases retain their original session and flush on
restored desktop connectivity, even after the old runtime is disposed.

Offline previews expose `input/default`, `input/retry`, `input/pending`,
`input/offline`, `input/files`, `input/upload-failed` and
`input/unsupported-directory`. Deep links accept `locale=en|zh` and
`theme=light|dark`. Real host file proof and paired transport need separate checks.
