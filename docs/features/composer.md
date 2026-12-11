# Chat composer slot

Desktop chat renders one composer in a shared slot below the transcript. The
slot's registry resolves the current entry by priority: session decisions,
MCP App consent, app/widget input forms, an explicitly opened composer, realtime voice, a session
handoff offer, then the regular text composer. A decision pauses the lower-priority composer until it clears. Plan approval retains its
original full-screen review in the chat pane.

The renderer code lives in `apps/desktop/src/renderer/src/components/chat/composer/`:
the slot in `composer-slot/`, the text composer's drafts in `chat-input/`,
mentions and slash commands in `mentions/` and `slash/`, and the image and video
composers in `media-composer/`. The decision cards (permissions, questions, confirms,
input requests and the plan approval review) live in `components/chat/prompts/`.

## Opening native composers

Native composers register with `registerComposer(id, Component)` and open through
an explicitly scoped `composerForSession({ projectPath, sessionId })` handle:

```ts
const composer = composerForSession({ projectPath, sessionId })
const result = await composer.open('superone.image', {
  lifetime: 'sticky',
  prefill: { prompt: 'A quiet mountain lake' },
  signal,
})
```

The image id in this example must be registered by the image feature before use.
Unknown ids and missing sessions reject without changing the slot.
Registrations are in-process native components, not a
mini-app or agent API.

Each project/session pair owns a persistent base and a stack of temporary
entries. `once` (the default) pushes an entry; submitting returns its value and
pops it, and cancelling returns `null`. `sticky` replaces the persistent base
without disturbing temporary entries above it. Its first submission resolves
`open()` but leaves the mode visible; cancelling, replacing it, or calling
`returnToChat()` closes it. That method closes all entries for the owning session
and returns to its derived text/voice composer.

Entries expose controlled `value` / `onValueChange` draft state to the component,
so decisions and MCP App consent can temporarily replace it without losing edits.
The component receives `active` and guarded submit/cancel callbacks; outgoing or
covered forms are inert and must not bind active keyboard shortcuts. Read-only
session gates suppress opened composers too. Draft edits update the composer
without rerendering the transcript.

Switching projects, sessions or panes preserves each stack. Deleting its owning
session or project cancels all its requests. An abort signal closes its entry
even after a sticky submission, and unregistering a component closes its entries
in every session. Cancellation settles each promise once and removes listeners.
This state is transient renderer state; it is not saved across app restarts.

## Native image and video generation

The toolbar's attachment icon opens a shared action menu with Add Attachment,
Generate Image and Generate Video. The generation actions open persistent native
composers on every desktop harness. Image and video are separate composers
(`superone.image`, `superone.video`) built from shared parts and laid out like the
chat composer: an Image or Video mode chip whose icon turns into a close control
on hover (the same chip as Codex plan mode), selectors styled like the model
selector, and a status row under the box. Existing chat text, rich content and
attachments stay in the chat draft; supported attached images also seed the
reference list. Its toolbar keeps the mode chip,
model, ratio and size on the left, and a single send button on the right. The prompt starts at one row and grows with content; Enter
generates, while Shift+Enter and Alt+Enter insert a newline.

Reference images (PNG, JPEG, WebP; up to 8 and 24 MB) are dropped or pasted
anywhere on the box; video also picks them from its reference area, where each
can be marked as start frame, end frame or reference (start and end frames are
unique). The image prompt (`ImagePromptField`, TipTap) has no reference area
and keeps its placeholder to one short line: pictures dragged or pasted in each
sit in the text as an inline attachment chip, like the chat input's. The prompt keeps a
chip as a private-use token around the reference's id (`prompt-tokens.ts`): a
new picture is appended at the end, deleting its chip drops the reference (the
prompt's undo brings it back), and the request names each token as the receiver
numbers the pictures, `image N` for the model or `attached image N` for the
agent. A prompt of chips alone does not generate.

Reference images reach the provider at full size unless they exceed the model's
input limits. The image and video services shrink only those
(`media-gen/reference-fit.ts`), to the limits in `referenceImageLimits`
(`media-gen/capabilities.ts`).
- The limits follow each model's official API documentation: bytes per image,
  pixel count, longest side, and a request-body cap shared across images.
- They are matched by model id, so a relay serving the model gets the same rules.
- An unrecognised model gets the tightest common limit: 10 MB, 4096 px.
- Minimum sides and aspect bounds are left to the provider's error.

The controls follow the selected model. Each model reports the capabilities of
the adapter that serves it (`media-gen/capabilities.ts`, keyed by adapter kind
and, for New API, by the vendor behind the model id): image aspect ratios and
sizes (pixel sizes or the 1K/2K/4K tiers), and video aspect ratios, resolutions,
durations, seed, audio, watermark, fixed camera, and which reference roles it
reads. A control the model does not read is not shown, and a video model without
image inputs hides the reference area. Switching models keeps values the new
model accepts and resets the rest to Auto. Video resolutions are sent as pixel
sizes, which every adapter maps onto its own tiers; Sora has no ratio control
because its size carries the orientation. A model whose endpoint no adapter
serves gets the common controls.

The video toolbar shows at most four controls on one row, in priority order
(model, ratio, size or resolution, duration). The rest (audio, seed, fixed camera,
watermark), and any of the four that do not fit at the current width, live in a
More Settings panel behind a sliders button, where each appears as a labelled
row; on/off options become switches. The image toolbar keeps model, ratio and
size out; a host's own options (the AI image editor's) sit in More Settings.
Widths come from an invisible copy of the controls, so changing a label or the
pane width re-fits the row.

`openMediaComposer(target, kind, { lifetime, prompt, references, prefill, signal })`
loads and registers both composers lazily, then opens the session's stack. A
user-started request chooses Generate Here or Ask Agent: video next to its
Generate button, image from the menu its one send button opens on hover (the
button's icon and label follow the choice). Generate
Here calls the provider and keeps the completed result in the composer with Copy,
Save, Insert into Draft, Send to Agent and Use Results actions. Use Results
resolves the open promise; a temporary composer pops and a persistent one stays.
Send to Agent inserts the result into the owning chat draft and sends it through
the ordinary session send path. Image attachments, paste chips and mentions
preserve their order. A failed admission leaves the draft available; retrying
insertion does not duplicate generated attachments. Later edits are not erased by
a send acknowledgement. Insert into Draft returns to the ordinary chat composer.
Ask Agent sends one new user message instead: the prompt and the chosen settings
under the media tool's argument names, with the references as image attachments
whose roles are given by attachment number. Like chat attachments, these keep
their full-size originals, and the message waits until they have reached the
agent. The chat draft is left untouched and the composer closes after the
message is admitted.

An agent's `media_generate_video` call is reviewed in the same video composer,
shown in the decision slot instead of opened on the stack. It starts from the
agent's parameters fitted to the chosen model's capabilities (carried per model
in the confirmation payload) and its reference frames (read-only), and offers the
same controls as a user-started video. There is no run-mode choice, no Auto
values, and no exit chip. Generate replies with the edited parameters in
`formAnswers.paramsJson`, which the tool submits; Reject replies with optional
feedback for the agent. Agent-started image generation has no confirmation yet;
the image composer's selectors and frame are independent of the stack so a
future confirmation can reuse them the same way.

Models are enabled models from the existing `media:image` and `media:video`
consumers, filtered independently by capability and usable credentials. The
selected credential/model pair is validated again before generation; a removed
model does not silently fall back. Model loading, catalog errors and the empty
state appear inside the model selector. Its Models heading has a provider-settings
icon immediately before refresh; refresh also retries failed or empty catalogs.
The image box absorbs the regular composer's status-bar height
inside its prompt area, keeping its top edge in place when replacing the
entire text composer. The slot's measured resting text height accounts for
wrapped placeholders and chat density. Only generation progress and errors
add a row below it.

The preload `window.environment` media API owns generation, cancellation, video
status and unfinished-job recovery. Provider SDKs and secrets stay on the desktop
Host, which calls the existing media-gen services with `source: 'human'`. Remote
sessions use the same Host credentials and sync-zone artifact delivery as agent
media tools. Desktop paths are retained for previews and saving; remote video
links can enter the agent draft only after delivery to the node finishes.
An unsent remote draft first gets a node session without starting an agent turn;
its latest draft and mosaic pane then adopt that identity before the media mode
opens. Navigation during this preparation does not redirect the request.

Generation runs survive approval or consent preemption without restarting or
sending twice. Closing an entry or destroying its window aborts its image request
or in-flight video submission. Once a video has been submitted, its provider task
id is durable: checks run every 30 seconds while the composer is active, can be
paused or requested manually, and resume from unfinished human jobs when the
composer reopens. Pausing or closing stops future checks; it does not cancel the
provider's render. Concurrent status checks share one fetch/download. Transport
errors retain the pending job for retry. Composer form drafts remain renderer
local; only the submitted video handle survives an app restart. `session` output
and the declarative external composer API remain proposal open questions.

## Decision queue

Each session owns its pending decisions. Desktop displays them in this stable
order: permissions in arrival order, then AskUserQuestion and Codex async
questions, then full-screen plan approval. Async requests retain transcript
arrival order. Agent input forms follow questions and precede plan approval.
Only the first item is interactive. Answering an item advances the
queue without displaying a position or remaining-count indicator.

Permissions continue to use `PermissionPrompt`, including MCP elicitation
forms. Questions continue to use the shared question form. Decision, app-input
and app-consent composers share one height cap; past it, only the content
between a card's header and its actions scrolls, so the frame and primary
actions stay in view. Plan approval replaces
the chat body with its existing review surface and approval controls once
permissions and questions have cleared.

Codex async questions use the same decision form, while the agent continues
working. The queue advances after the answer is accepted; failed delivery keeps
the input available for retry. Each accepted answer appears as a user message
with the full question in a muted quote and the answer as normal user text,
without an answer label. The message stores the question
snapshot, so paged history can render it without loading the original turn.
Pending async decisions are restored independently of the transcript page.
The phone uses the same form in its bottom dock and the same user bubble.

Worktree-removed, disabled-harness, and remote-locked states retain their
existing read-only behavior and suppress session decision prompts.

While a session waits for its previous runtime process to exit
(`runtime_handoff`, Codex today), desktop and phone show
`RuntimeHandoffBanner` in place of the composer. It offers Stop while a send
waits (giving up that send; the old process still exits on its own) and Force
Quit when the host serves `session.forceQuitPreviousRuntime`. The wait ends on
its own when the process exits; see
[Codex contracts](../harness/codex/contracts.md#one-writer-per-thread-until-its-process-exits).

A session another client drives shows a banner in place of the composer that
names the holder (`RemoteControlBanner`, from the session's control holder).
On the computer the session runs on, a controller desktop's hold offers
Disconnect. On a controller, the host window's hold offers Take over, a phone
or another controller is shown read-only, and a session the host took back
offers Reconnect. The rules are in
[remote-node-service.md §9.4](../architecture/remote-node-service.md#94-fenced-control-leases).
For a session on a node, desktop or CLI, the composer's catalogs (models,
efforts, API providers, skills and commands) and Git state come from that
node through the same methods (`harness.resources`, `provider.listModels`,
`git.*`). Which harnesses the composer offers, and whether a session reads as
disabled, follow the node's `capabilities.harnessIds`
(`useProjectHarnessCatalog`), not this desktop's Settings → Harnesses.

## Handoff animation

The slot reuses the realtime voice composer's handoff: the outgoing composer
drops for 200 ms, then the incoming one rises for 240 ms. Both are absolute,
bottom-anchored overlays. Only the text composer's shortest resting height at
the current width participates in layout; there is no slot-height animation or
post-entrance settling phase. The moving composer carries the chat card background on an opaque pane,
so each uncovered part of the transcript is visible immediately. Liquid glass
already paints that translucent card on the pane, and the stage stays clear
there so the two layers do not compound. The stage's top gap stays
transparent, transcript included, above the text composer. Only the extra
height of a grown composer is clipped, so messages do not show through the
body of the glass. Question, permission and other scrolling popups draw
their scroller up through that gap and keep only the focus ring's clearance,
so the card covers the gap instead of leaving a pane-colored strip above it.
Glass clips that covered strip as well. Until text has
been measured, the slot uses a density-scaled default baseline.

The slot reports its untransformed overlap only when geometry changes. The
transcript adds that much scroll allowance, without resizing its viewport or
moving its follow line. A taller composer, including text growing with its
draft, covers the tail. Scrolling past the line reveals it; following then
keeps the revealed end above the composer. When the composer shrinks, already
revealed space is retained as bottom padding before the browser can clamp the
scroll position. New content fills it and scrolling up releases it. Resizing
the chat itself keeps a following tail at the bottom edge. The empty-pane
landing needs no translation because its layout never changes on handoff.
Request identity also
triggers a handoff between two
permissions, a permission and a question, or successive MCP App consents.
The outgoing request remains visible but inert until its exit finishes. Reduced
motion switches immediately. Plan review keeps its existing full-screen flow.
Switching sessions discards the previous session's outgoing snapshot.
The handoff clips at the slot's bottom edge, keeping content suspended above
the default composer (such as the empty chat's directory hint) visible as it
slides. The chat root uses `overflow: clip`, not `hidden`: the base composer
restores the caret on mount while it is still below the slot, and focus (or the
editor's scroll-into-view) would otherwise scroll the nearest overflow-hidden
ancestor, lifting history with it until the rise shrank the overflow again.
Height-capped decision content retains its bounded scrolling area.
That scroller is pulled through the stage's top gap and keeps a few pixels
of padding, enough for the focused card's ring. Matching the full gap would
leave an empty strip of the pane above the card.

All ten SuperOne host confirmation families emit the same `permission_request`
event: terminal commands, configuration, automations, video generation,
collaboration, session cleanup, device control, Computer Use grants, WebMCP
trust, and mini-app calls. They enter the session permission queue regardless
of the active harness; replies resolve the host confirmation before reaching
the harness backend. MCP elicitation forms use the same permission composer.

## Session handoff

Below voice and above the text composer, a long session whose prompt cache
expired offers a handoff to a new session
([session-continuation.md](session-continuation.md)). It replaces only a
writable text composer and waits while the editor has focus; once the session
is continued, the text composer shows a row that opens the new session.

## Draft, focus, and keyboard rules

The text, rich-text document, and attachments remain in the per-session chat
store while the regular composer unmounts. When the queue clears, the editor
restores focus only if that editor held focus before a decision or opened composer
displaced it.
Side-chat input stays in that transient session store. It never becomes an
environment draft through autosave, navigation, project carry, or quit flush,
even before its first visible message.
Decision buttons and newly mounted MCP form fields do not take focus when the editor was focused within the last
second. The decision prompt's container takes it instead, so the pane keeps its
keyboard shortcuts after the editor unmounts; it leaves focus alone when the person
is working in another surface. Escape in a prompt's text field moves focus to that
container rather than blurring to the page. The base composer does not auto-focus on return when no focus needs
restoring. The restore request targets the owning session and is issued after
the editor mounts; old restore requests do not take focus on later mounts.

Image attachments are downscaled to at most 2000 px for the agent to view: Claude,
ACP and OpenCode get them inline, Codex as `localImage`. When the copy was
downscaled, the full-size original is kept for file-path tools, and the
attachment note names it instead of the copy. An attachment chip placed between
words stays in the agent's text by that same name (`like [image: "style.png"] at
night`), so the sentence keeps its meaning; chips before or after all the text are
left to the note. The bubble keeps the chip itself. So that a name points at one
file, an attachment entering the draft (a paste, a restored send, a picture from
the AI image editor) is numbered past the names already there: `image.png`,
`image-2.png`.
- **Where the original lives:**
  - Local session: the user's own file, or a pasted image beside the turn
    attachments.
  - Remote session: the original goes into the session's sync zone when the
    image is attached, and uploads to the node in the background (see
    [session-sync-zone.md](../architecture/session-sync-zone.md) §6).
- **While it uploads:** a progress ring sits over the chip's dimmed thumbnail,
  and Send is disabled with a waiting spinner. Progress advances a 4 MiB chunk
  at a time, so a spinning arc stands in until the first chunk lands.
- **Upload failures stay in the composer:** the upload finishes before the
  message exists, so a sent bubble never shows one.
- **If the upload fails:** Send stays disabled.
  - The chip offers Retry Upload.
  - When the last chunk may already have landed, retrying is unsafe (E090-3),
    so the chip asks for the attachment to be removed and added again.
- **A missing original:** a send whose original has gone is refused rather
  than naming a dead path.
- **If the original cannot be kept when attaching** (a disk error, or the node
  is unreachable): the image is not attached and a toast says why.
- **Drafts** carry only the original's path, never its bytes.

Other files dropped or picked into a composer become file mentions:
- **Local session:** the mention names the file where it is.
- **Remote session:** that path means nothing on the node. Each file is copied
  into the session's sync zone under its own name (`attachment/<uuid>/<name>`),
  and the mention names the node's copy. It uploads like an image original:
  - The chip shows a progress ring, and Send waits.
  - A failed upload shows an alert; clicking the chip retries it when that is safe.
  - The chip keeps the staged path in the draft, so a restored draft still waits.
- **Limits:**
  - Folders are refused with a toast.
  - A file over 100 MB is confirmed first.
  - A node without a sync zone refuses the file, and nothing is attached.

Pasted text becomes a paste chip when it runs past three lines or reaches 500
characters (`isComposerPasteChip`); a shorter paste, and a paste that is one
link however long, stays text. Every bare `http(s)://` URL in the draft or a
sent bubble (`findWebLinks`) is drawn as a chat link, with the site's favicon,
while the text itself stays plain. On desktop, hovering a link shows the page's
Open Graph summary with Open in Built-in Browser, Open in External Browser and
Copy Link; it closes when the pointer leaves. In the composer that card is the
only way to open a link, so a click still places the caret. The phone styles links in its composer without
making them tappable, and opens them from a sent bubble like markdown links.

A session open in more than one window (the main window and a spawned mini
window) shares one draft: text, chips, attachments, browser annotations, image
edits, and selections are relayed through the main process, which also seeds a window that
opens the session later. Browser annotations go to the session that owns the
browser tab, so marking a page in the main window fills that session's composer
wherever it is shown. The page's marks follow the chips: removing a chip in any
window, or sending it, drops its mark from the page.

Enter, Space, and digit shortcuts are ignored while a permission or question
card is rising into the composer slot. Enter approves once that entrance
animation ends. Reduced motion, and a session that opens onto a decision
already at rest, skip the rise, so Enter works immediately. Plan approval,
app input, and the continuation handoff do not use that rise; they ignore
the same shortcuts for 500 ms after they appear. Keyboard handling is scoped
to the owning chat pane, so prompts in another pane do not consume the user's
keystrokes.

Collaboration-child prompts remain in the child session; they are not forwarded
to the parent composer.

## Decision text fields

Feedback, question answers and option notes start at one row and grow as text
wraps or newlines are inserted. They shrink when content is removed, up to five
visible rows before scrolling internally. Width changes recalculate their height.
On wide panes, single-line decision feedback sits to the right of the action
buttons. If it exceeds that inline width or contains a newline, it animates to
the full row above left-aligned buttons, with a newline shortcut hint on the
right of that action row. Removing enough text restores the
inline layout; narrow panes keep feedback above the buttons. Input key hints
are omitted, while action buttons keep their shortcuts.
The newline hint uses shared keycaps, with Shift/Option symbols on macOS and
Shift/Alt labels on Windows and Linux. It fades in and out; reduced-motion
preferences disable the hint and layout animations.
Enter submits feedback or a complete answer; Shift+Enter and Alt+Enter insert a
newline, matching the text composer. IME composition keeps its Enter key.
Both newline shortcuts preserve native undo and redo history.
While those shortcuts are held, newline shortcuts remain editable and Enter in
a feedback field does not submit. Once they are live again, Enter in feedback
rejects.

Configuration notes and descriptions use the same growing field; Enter does not
apply configuration edits, which still require the confirmation button. Other
scalar settings stay single-line. MCP form free text grows unless it declares a
format, a pattern, or a maximum length of 80 characters or fewer. Those constrained
fields and list-item entry keep their original controls and validation. Touch
question forms retain native Return for newlines and their explicit submit button.

## Declarative input requests

An input request is a session-owned, once-only form with a title, optional
description/submit label, and flat MCP elicitation `requestedSchema`. It reuses
shared parsing, validation, fields and steps. Nested objects and OpenAI preview
descriptors are rejected. The `permission_request` transport carries
`requestKind: 'input_request'` and trusted origin/output metadata; it represents
input rather than approval.

The complete priority is real permissions → questions → agent input → full-screen
plan → MCP App consent → app/widget input → opened native composer → voice/text.
App/widget forms do not block questions, plans or consent. Covered forms retain
values, current step and picked resources across session navigation. Submission,
cancellation or owner/session disposal releases the form. An unrelated agent
interruption preserves app/widget forms. Drafts are local to each client and do
not persist across app restarts.

- Mini-app frontends and widgets call `window.superone.composer.open(spec,
  { output? })`. Default `caller` output returns `{ status: 'submitted', values }`
  only to the opening view. `agent` sends a normal user message and returns
  `{ status: 'submitted' }` without values. Both wait for submission or neutral
  cancellation; admission failures reject. The container supplies identity.
- A local mini-app Node Host uses the same spec/output/outcome contract at
  `context.composer.open(spec, { output?, session?, signal? })`. The session must
  authorize the app; an omitted session requires exactly one authorized holder.
  Only Node accepts trusted session and AbortSignal options.
- Legacy widget `window.requestInput(spec)` keeps `agent` output and opening-only
  acknowledgement. It receives no values.

Closing/reloading a frontend cancels its caller forms. Its agent forms remain
in the session, without delivering values to that view. Host exit closes only
forms the Host opened. Standalone tool views that open a form remain mounted
when scrolled off screen. Host and views share the four-form app/session quota;
widgets retain one live form per completed message.

Phone widgets use a short opening receipt and completion pushed only to the
opening device/view. Human input has no RPC deadline. Disconnect preserves the
form; reconnect reads its outcome once, without polling. Offline releases keep
the original session and are sent when the desktop connection is restored.

The host validates values and generates agent-output message content before accepting
the send. The first accepted submission wins; retrying with its original
`clientMessageId` is idempotent. The unrelated chat draft, mentions and attachments
stay intact. Invalid values restore the editable form with an error and discard
the rejected bubble. Transport errors retain a failed-send bubble and the
original submission for retry. Permanently settled requests have no resend
action. Tool rows show status without duplicating the active form.

File fields use supplied choices and optional `userOptions.kind: 'file'`. Native
picker results or uploads staged for the exact request/field prove selection;
an arbitrary existing path is insufficient. The phone supports files but reports
unsupported directory fields and offers cancellation. Node-owned forms reject
file-picker fields. Native phone forms occupy the composer slot, keep the regular
editor mounted with its draft, and use explicit Submit/Cancel; existing sheets
and transcript questions retain their entry points.

External sticky forms, remote-node mini-app/widget forms and remote-node file
picking are unsupported. Mini-app WebViews on the phone, WebView composer content
and manifest contributions remain separate future work. Form waiters
have no host-owned deadline; generic Host Action and mini-app tool deadlines
remain unchanged. Pinned Codex uses a 24-hour MCP tool limit; the stdio bridge
omits its former short timer for tool calls. Claude SDK and Grok/ACP client
timeout behavior has not been verified with live provider calls.

## Mentions

Desktop and phone composers share one `@` grammar.

A plain `@foo` (at least two characters, and not a portal query) also lists
matching environment names, fuzzy session titles, and git branch, tag, and
worktree refs. Sessions and each git kind show at most three. A `/` stays in
that query: branch names contain one, and `@feat/` still searches sessions
and refs. Browsing a directory that exists is
unchanged. A missing directory, or a scoped file search that comes back
empty, falls back to an unscoped file search of the whole query. Bare `@`
does not. Those groups and files form one block after capabilities,
collaborators, desktop apps, agents, mini apps, and MCP sections. The block
is ordered by the best match in each group. After the tier, a run that ends
at the end of the text or just before a separator beats one that continues
inside the same segment, then a shorter segment wins, then a shorter text.
An equal score keeps branches, then worktrees, then tags, then sessions,
then environments, then files. Session titles are searched on the host that
owns the active project, across every project on that host. Commits, issues,
and pull requests stay out of that plain list.

`@session` lists recent sessions across those projects. `@session <title>`
searches titles the same way. An optional project argument remains:
`@session <project> <title>` and `@session <project> ` scope the list when the
first token is an exact project label, compared case-insensitively and followed
by whitespace. Every project with that label is in scope. Otherwise the whole
rest is the title. While that first token is still being typed, prefix
completions for project labels sit above the sessions; choosing one rewrites
the query to `session <label> `. Bare `@session` does not list projects.
Unscoped rows show the project label. Scoped rows hide it. A session active
at least a minute ago shows that age beside the project, as `12m`, `3h`, `2d`,
`1w`, `4mo`, or `2y`. Anything newer omits the age.

`@env` lists this machine, remote CLI nodes, and other SuperOne desktops this
computer can control. In a session on a remote node, the list is that node
plus the other desktops and nodes of its device mesh that grant it at least
one capability. A machine the desktop also lists shows its sidebar name and
connection state; the node cannot tell the state of any other member, so
those rows show none.
`@env <name>` filters that list. Typing `@` and a
machine's own name, including a name with a space such as `@Mac mini`, matches
that row in the plain list while the typed text is still a prefix of a known
label. A chosen row becomes an environment chip. The message tells the agent
to omit `environmentId` for this machine, and to pass `environmentId` for any
other machine, including `session_collab_request`'s `environment` field.
Paired phones are not listed. `@environment` stays a plain name search.

`@claude`, `@codex` and the other collaborator rows are the session host's own
agents. A collaborator on another machine is chosen through
`@agent <env> <name>`: `@agent` lists the machines the session can launch
collaborators on, as `session_collab_list_agents` lists them for that host,
by sidebar name. Choosing one rewrites the query to `agent <label> `, which
lists that machine's collaborators; a label may contain spaces, and the
longest label the text starts with wins. The chip reads `Codex · Mac mini`
and stores the machine's environment id. The message pins the agent id and
that environment, so the agent launches it there.

`@git` and `@gh` still open on a kind picker. `@git <query>` searches branch,
tag, worktree, and commit together. `@gh <query>` searches issues and pull
requests together. `@git <kind> <query>` and `@gh <kind> <query>` stay on that
kind. A kind counts only after whitespace follows it, so `@git br` can still
complete to `git branch ` while the mixed search runs.

A title, file name, or ref name matches in four tiers, case-insensitively:
it starts with the query, the query starts right after a space, `/`, `-`,
`_`, or `.`, it contains the query, or the query is only a subsequence.
Within a tier, a match that ends on a segment boundary wins, then a shorter
segment, then a shorter text. Sessions then keep the host's recency order.
Git refs then put the checked-out ref first, then recency. Files keep the
fuzzy search order. An empty query is the recent list. The host's SQL and
title scan still order by the four tiers; the composer re-sorts the rows it
shows. Branch, tag, and worktree scans are cached per folder for a few
seconds and dropped when that folder's git reads are invalidated. Commits
and GitHub searches are not cached.
