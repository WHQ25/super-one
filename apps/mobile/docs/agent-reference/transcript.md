# Mobile transcript and attachments

Paths below are relative to apps/mobile unless repository-qualified.

## Runtimes

| Runtime | Owns | Does not own |
|---------|------|----------------|
| **RN shell** | Pairing, nav, native `TextInput`, sheets, MMKV, chat-core reduce, host batching (≤1/33 ms) | Transcript paint |
| **Chat WebView** (`@superone/chat-view`) | DOM paint of reduction patches, scroll, expand | Re-reducing `AgentEvent`s |
| **Terminal WebView** | xterm frames | Event ACK / seq |

Current hosts return history-navigation support on the transcript window. A cached
window, authoritative read and completed subscription share one document
baseline. Later stages send complete changed rows over the acknowledged bridge.

The authenticated client retains four recent session windows. Pending writes
are immediately readable. Idle writes trim retained windows to the disk
budget. Expanded process pages use a separate 2 MiB cache keyed by environment,
session, fold revision and page position. A prepared session link uses a bounded
window when its target has an independent host window holder. A candidate on
the same holder retains the source transcript until the user switch commits.

Voice timeline segments, their backing rows, and off-screen MCP App composer
sources accompany the authoritative first window. A reader that still has the
same projection can offer its digest on reopen. Each hop verifies the digest
after shaping for its reader, and the client restores those arrays before
painting. The active voice session and current controls travel on every open.
The phone retains up to four auxiliary projections of at most 2 MiB each.

Never nest the chat WebView in an RN `ScrollView`. Input is native, except the
document's bottom dock (`BottomDock`): mod panes, a command's output and the
pending AskUserQuestion form, pinned above the composer so a Claude mod can wrap
them (`ModCommandOutputSite`, `ModQuestionSite`). Their data rides the
projection (`pendingQuestion`, `slashCommandOutput`); answers go back through
the `answerQuestion` / `dismissQuestion` / `dismissSlashOutput` native actions.
A shown question card stands in for the composer, as desktop's decision composer
does: `mobileInputSurfaces().question` hides the text and voice composers (the
editor stays mounted with its draft; todos stay), so the dock pins to the screen
bottom. On touch the tabs read Q1, Q2 and the header and full question sit above
the options; under the dock's height cap only the options scroll.
While a dock field holds the keyboard (`documentInputFocus`), iOS turns off
`MobileKeyboardFrame`'s avoidance: WKWebView already insets its visible area by
the keyboard, and shrinking the WebView too left it zero points tall. The
composer's action bar stays collapsed then, since its own keyboard check cannot
tell whose field raised it. Fields there are under 16px, so the document's
viewport sets `maximum-scale=1` to stop WebKit zooming onto them.
`Loading…` is only for switching to an existing session: the
previous transcript must not stay on screen while restore runs. Keep the
WebView mounted at opacity 0 under that cover *and* under the new-session
landing (`opaque={false}`, themed background, pre-paint script) so the first
send and a session switch both reveal an already-themed document. Unmounting
it remounts onto WKWebView's white default and flashes in dark mode. Leaving
the landing injects `reset` so a previous transcript cannot leak into the
next first send. The first send itself has no "Starting session…" / loading
copy: the composer empties, and the user bubble and title are painted, before
the draft flush and the `session.create` round trip (`ChatRuntime.stageTurn`),
and an empty assistant shell reserves the message footer ("Creating session…" →
"Sending…") inside the WebView until the assistant's `message_start` lands.
The live reply uses the same footer layout and replaces the pending label with
normal duration and token metadata. MCP startup and every harness’s API retry
state share this footer. Retry counts, countdowns and short reasons use its
muted styling; retries before an assistant starts reserve the same footer,
without attaching the new turn’s status to an older answer. Every
live send paints its own bubble the same way, under the `clientMessageId` the
host echoes back. Create failures still surface on the status line from the
host `session.create` error, and hand the cleared draft back to the composer.
A picked picture is re-encoded on the phone before anything else sees it
(`src/chat-image-encoding.ts` decides, `expo-image-manipulator` encodes): the
library returns assets as stored — HEIC on every iPhone — and the host's Read
tool and the model accept only JPEG/PNG/GIF/WebP, so HEIC/TIFF/AVIF become
JPEG, anything over 2048 px on its longest edge is scaled down, a PNG stays PNG,
a GIF is never touched, and the bytes are sniffed afterwards rather than
trusting the picker's mime type. The user bubble shows each attachment as the
desktop's inline chip (`AttachmentChipPresenter`, see the user bubble in
`docs/architecture/chat-core.md`): a picture opens the native viewer, a PDF the
file preview page (`previewAttachment`); the optimistic bubble carries the same `image` /
`document` blocks the host builds, because the host's echo is deduplicated
away and a reopened session must look the same. A transcript loaded from the
host carries only a 256 px thumbnail per picture (`ImageAttachment.preview`,
cut by `apps/desktop/src/main/remote/attachment-thumbnail.ts` on every
mobile projection: restore, history pages, the live `user_message_appended`);
tapping the chip fetches the original through the `loadAttachment` native
action → `session.attachment` RPC, memoised per session in `ChatRuntime`.
A picture attached to a send crosses the wire exactly twice (draft flush and
`session.send`): the host strips attachment bytes from `draft.list`,
`draft.upsert` replies and `draft_changed`, `prepareSend` opens the draft with
`omitContent`, and the `user_message_appended` echo carries only the thumbnail
(`stripEventForRemote` in
`packages/runtime/src/stream/delivery/remote-content.ts`). Every frame is still
AES-GCM'd; `src/native-crypto.ts` swaps the relay-client's pure-JS
`@noble/ciphers` (~1 MB/s on Hermes, synchronous) for OpenSSL via
`react-native-quick-crypto` at app start, so do not expect a JS profile to
show the cipher any more — if a send is slow again, count the crossings first.
The conversation tick rail also lives in the chat WebView (`ChatScrollIndicator`),
where it can measure and navigate the transcript without round-tripping through RN.
The host disables its native vertical scrollbar. `ChatScrollbar` shows a document
overlay during manual scrolling (including momentum), hides it after inactivity,
and clears it before automatic following or navigation.
Its turn outline and tick curve are shared with desktop. Touch scrubbing previews
questions and replies, then jumps on release; compact ticks expand/collapse history.
Navigation mounts a bounded neighborhood around the target, and paging moves in
both directions while retaining a visible anchor and the 40-message DOM ceiling.

## Selection menu, quotes and comments

A chat-view WebView sets `menuItems` (`src/ui/selection-menu.ts`): Copy, Add to
Chat and Add Comment replace the system menu on both platforms, so Android's
text-processing entries from other apps never appear. The menu only reports the
tapped key, and Android may have collapsed the selection by then, so the
document remembers the last selection on `selectionchange` and runs the item on it
(`useSelectionActions` in `@superone/chat-view`). Quotes use the desktop's
Markdown-of-selection and comment anchors (`@superone/ui/lib/...`).
RN owns the quotes and comments (`useComposerQuoteUi`): chips above the field, a
native Post-it (`ui/comment-note.tsx`, the desktop note's paper and behaviour:
a tap outside saves, X cancels or deletes, Back drops the edit) floating over
the page instead of pinned in the transcript, and a `setComments` message the
document paints as the desktop's strokes and pins. A send appends them with
`messageContextSuffix` and the message's display fields, as the desktop does.
Over an open file preview the note renders inside the preview's Modal, its own
native window. Parked remote drafts and continuations carry none, and scheduled
sends leave them in the composer.

## Progressive loading

Opening a session starts with a viewport-sized `session.transcriptWindow`
containing projected rows, reducer state and an epoch/version cursor. A host
without that method supplies the newest eight projected rows, state and the
active turn through `session.load`. Older rows arrive one page at a time. Thinking,
tool inputs/results, commands and diffs arrive as opaque detail references and are
fetched through `session.subscribeDetail` only when opened; collapsing unsubscribes.
Streaming reasoning starts collapsed (`DeferredReasoning` in `@superone/chat-view`)
and a manual expansion stays open when it finishes. The tick rail covers the full
timeline from `session.historyIndex`; a tick outside the loaded rows jumps via
`session.load` with an `anchorId` (`ChatRuntime.loadHistoryWindow`).
`ChatRuntime.restoreMetrics` (logged as `[SessionRestore]`) times request phases and
bytes; it does not measure WebView startup or first paint.

Live paints cross the bridge as changed rows — `messagePatches`, plus `messageOrder`
only when rows are inserted, removed or reordered (`src/transcript-projection.ts`) —
through the acknowledged `TranscriptDelivery` (see transport.md). Never inject the
full transcript per tick: WKWebView can silently drop a large, unacknowledged
`injectJavaScript`, which left live turns stuck on Reasoning with the following
text never painted.
