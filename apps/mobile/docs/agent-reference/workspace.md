# Mobile workspace and navigation

At widths below 768 px the shell is single-pane. The iPhone Duo inner panel
(about 669×951 pt) is the same in portrait: the workspace is a drawer, not a
column beside the session. Held landscape — the book — it keeps a resident
sidebar, 280 pt when the hinge is flat or not yet known, and one leaf
(`width / 2`) when it is only partly open. A portrait crease runs across the
height, so that pose stays a drawer too. The cover (about 466×678) stays a
phone drawer, and it is the only Duo pose that locks portrait: the lock drops
as soon as the hinge leaves closed. It keeps its top inset. While the keyboard is down, the
pane reaches through the home-indicator inset and leaves a 10 pt bottom
margin, so the composer sits near the glass. On the inner
panel the pane background runs to the glass and its content keeps a 10 pt
margin, with only a 10 pt bottom margin. Held
landscape, the session column keeps the full top inset so the clock stays
clear. Held portrait, the clock sits in the top-right corner, so a session
header shares that band and its trailing control stays left of the cluster;
a screen with no header still starts below the full inset.
At 768 px and above a tablet keeps the workspace beside chat, terminal,
settings, files, and the git pickers. A landscape phone is wide enough for
that pane but only ~390 pt tall, so it keeps the sidebar on **chat only** —
File Preview, Files, Terminal and the rest take the full width
(`shouldUseTabletMultiPane`). The composer follows the same height gate
(`shouldUseTabletComposer`): compact on a landscape phone, boxed card on a
tablet.
The mesh devices screen (`screens/mesh-devices-screen.tsx`) is presentational.
Settings mounts it, including the dictation choices, only while the stored
experimental value is `'1'`.

**Projects and sessions are not screens.** `WorkspaceList` owns both lists the way
the desktop sidebar does, so `routeHierarchy` stacks chat directly on `pair`; back
from a chat opens the drawer and must not end the session. New entry points for
project or session navigation belong in that list, not in a new route.
**`WorkspaceDrawer` and `WorkspaceSidebar` are two mounts of one surface**, not two
surfaces: the drawer adds a scrim, a slide and a close drag, the sidebar a pane
(280 pt, or one Duo leaf when the hinge is partly open), and both render the same `WorkspaceList` from the same props object
(`workspaceList` in `MobileApp`). **The drawer is an overlay in the shell's view
tree, not an RN `Modal`.** A `Modal` is a second UIKit presentation, and inside
one Reanimated's layout animations left a reordered session row stuck invisible
at its old frame on iOS (its touch target over the next project), while UIKit's
one-presentation-at-a-time rule turned every sheet opened during the drawer's
fade-out into a race. The overlay is mounted last in `MobileOverlays`, keeps
itself mounted through its own close animation, and owns Android back while open. The header lives in the detail column, so that
pane is full window height rather than sitting under the session title. That pane
used to be a *session* list for the active project alone, which meant a landscape
phone could only switch project by opening a modal drawer on top of the list
already on screen — so while the sidebar is up the header drops its
`WorkspaceButton` as well as its connection line; one `sidebarVisible` prop covers
both. Only the drawer passes `onLeave`, because only it has something to close.
Because `pair` is chat's stack root, the native back gesture there would show the
device list — so chat sets `gestureEnabled: false` and `EdgeSwipeArea` (a
`PanResponder` strip narrower than the transcript's own gutter, laid *over* the
WebView, because an ancestor `View` gets no say in a WebView's native gestures)
spends that edge on the drawer instead. Android's back button does the same. The
drawer's Disconnect button is then the only way back to the device list. The
drawer closes on the mirror gesture, a leftward drag anywhere on the panel — which
only reaches it because `SwipeRow` claims a drag *only* in the direction that row
can actually travel; a closed row that swallowed leftward drags would block the
close over most of the list. Inside a focus a rightward drag goes up one level
(`claimsSwipeBack`): over the bar or a blank stretch any such drag, over a row
only one that starts within 24pt of the panel's left edge, because the row's
own rightward drag reveals its actions. Android back climbs out of a focus the
same way before it closes the drawer.
The list itself is `SessionListBody` over `useProjectSessions`. An expanded
project scrolls inside 256px, mounts only the visible window, and loads the
next page of `SESSION_PAGE_SIZE` (30) near the bottom. There is no Show more
control. A clipped edge fades 24px, and only while that edge still hides rows.
Expanded collaboration children scroll in their own 144px list. While that
list is collapsed, only a child waiting on user input stays inline under the
parent. A rightward swipe paints Settle, then Pin, then Delete
against the title. A running turn or a live voice call hides Settle; a row
already in Settled offers Unsettle and Delete.
The host still pages *rows*, so a page can stop inside a parent's children.
The list keeps asking for the next page while those rows add nothing visible.
A node's `session.list` returns no total, so each read asks for one row past
the page to learn whether more follow; a refresh of the loaded rows must not
report one more, or the list pages for it and redraws its loading row.
A live child the list has not paged in yet is inserted from `session_activity`,
whose `parentSessionId` nests it under its parent.
Live work stays prioritized at the top of an open project, matching the desktop
sidebar: groups that are running, unseen, or waiting on the user sort ahead of
idle sessions. A collapsed project or collapsed environment hides running and
unread completions, keeping only rows waiting on user input; instead, collapsed
folder and device icons show a bottom-right corner dot (red for pending input
or an unread completion, green for running, red winning over green). In an open
project the session on screen is appended, not moved to the top, so switching
does not reshuffle the list. `session_activity` /
`session.activity` supply the live status and pending copy; the header
menu shows a red attention dot only for pending/unseen work so a closed drawer
still says the user is needed.
An expanded project ends with a **Settled** group (`sessionList.settled`, pages
of 20), folded until opened and absent when that project has nothing settled.
The count on the folded heading is the project's total. Collapsing the project
hides the group and does not fetch it. Settling sets `isSettled` and leaves the
open chat in place; the host drops the harness. Unsettle puts the row back on
the active list. A desktop that does not serve the method renders no group.
The composer being edited is not a sidebar row. Its draft is saved, and the
row appears when that session is left and `activeDraftId` clears.
**Pinned** and **Drafts** are their own groups, in that order, above Projects.
Each heading carries the desktop glyph — Pin, and NotebookPen — and folds from
the heading. Both start open. A folded heading shows a count and keeps its
rows mounted, clipped and out of the accessibility tree. The choice lives on
the workspace cache, so closing the drawer does not forget it. A draft already
on screen when the list mounts stays put. One that arrives later flies in from
the right, and opening one flies that row out toward the composer while the
rows below hold their slots until the draft being left takes its place. The
opened row stays out of the list until the composer claims it, so the two
never show together. That flight is there for a sidebar that stays on screen,
such as the Duo held as a book. Reduced motion skips it.

**Several projects stand open at once**, as on the desktop, so the session list is
owned per row (`WorkspaceProjectRow`) rather than per drawer — one shared list
state could only ever serve one project, which is what made this an accordion. A
row mounts its list the first time it is expanded, or as soon as a session in it
is waiting on user input, and keeps it mounted after; collapsing hides ordinary,
running, and unread rows without dropping the loaded list. Expanding unfolds the rows (height 240ms
+ staggered fade/slide) rather than snapping them in; collapse is 180ms with no
stagger. Reduced motion skips both, and so does any expansion the user did not
tap: the drawer remounts the list on every open with the active project already
in the expanded set (initial state, not an effect), and a row only animates
once its own header has been pressed. The first read's spinner takes over the
project row's folder glyph (same 18 pt slot, so nothing else on the row moves),
never inside the list, where it pushed the seeded rows down and back up on
every open.
Opening the drawer adds the active project to the expanded set without disturbing
the rest.

`ProjectSessions.loaded` is the "first read has settled" flag, and the empty state
is gated on it. Do **not** infer emptiness from `!busy`: `busy` only turns on
inside the effect, which runs after the first commit, so the list paints
"No sessions yet" for a frame before it has asked anyone.

The drawer keeps its loaded rows while it is closed:
nulling the project on hide cleared the list and made every open pay for a fresh
page-one fetch. **Updates are push-driven, not open-driven.** Every host
write that adds, removes, renames or reorders a row (a new user message moves it)
emits `session_list_changed` on the `sessionList` topic every connected device
subscribes to, with no top-level `sessionId`. When one session changed it carries
that row as the project page lists it (`upsert`) or its removal from the page
(`remove`); a bulk write, or a send being armed (the page lists those first,
so an old row must be read into place), sends the bare invalidation. Desktop
windows do not hear a row that only moved: they re-read their whole sidebar on
the signal. The shell reads it in
`onArrived`, off each raw batch as it arrives — not `onEvents`, which a session
restore holds back and then hands only to that session's runtime; drafts and
session activity are read there for the same reason. A delta patches the cached
list (`WorkspaceListCache.applyDelta`, re-sorted like the desktop page) and any
mounted list, so a closed drawer opens current without a read; Pinned and
Settled re-read only when the row can be in them. A read in flight while a delta
lands re-reads once (`deltaCount`), since its page predates the delta. A bare
invalidation bumps the list's revision, and the drawer re-reads only when that
moves. A reconnect bumps every list once — events sent while the socket was down
were never delivered. The re-read is `refresh()`: in place, no spinner, no wipe,
and a failure leaves the cached list alone. A mesh member whose grant narrows
harnesses gets only the bare invalidation (`rpc-topic-subscriptions.ts`): a
pushed row would skip the page's harness filter.

Project rows follow the same rule. The recents store (`recent-folders.ts`) emits
`project_list_changed` on a first registration, a removal or a rename; the shell
re-reads `project.list` on it and after every redial, keeping the shown rows if
the read fails. Without it a project added on the desktop — and every session in
it — stayed invisible until the phone re-paired.

The desktop half is wired at the **db layer** (`db/db-sessions.ts` notifies
`watchSessionList` from `session-list-watch.ts`), not at the callers: the same seven mutations are reached from
IPC, the session manager, automations and remote commands, so a notification hung
off each call site would be missed by whichever one is added next. `deleteSession`
resolves its project *before* the DELETE — afterwards there is no row to join
through. A command applies to the list only when it resolves `true`;
the shell reports the failure. Search is **not** in the list: it is global,
host-side (`sessionList.search`), and owns the `session-search` screen, which draws
its own field plus Cancel and therefore gets no header bar. The drawer also
carries a cross-project **Pinned** section above Drafts and Projects
(`sessionList.pinned`), and search plus new session sit at the *top*. The device it is connected to
sits at the *bottom*, reporting its connection state with
`ConnectionStatusIndicator` beside a disconnect and an app-settings action.
Reaching another desktop means disconnecting first, so that row is a
readout, not a link. There is **no project-settings screen**: every control it
held is already on the chat surface (model, effort, permission mode, sandbox) or
the new-session landing (harness, branch, worktree); `settings` is now the
app-settings placeholder.
Global search is touch-first: the field is plain text (no `-e`/`-p` flags or
usage guide), and device/project filters open as a compact `AnchoredMenu`
with Environments and Projects tabs; active filters show only as the filter
button's count. Session rows show project, environment and tag chips like
desktop, with the tags the query hit first.

In a mesh the list starts with the mesh's name (`SidebarMeshBar`, outside a
focus); with several joined, pressing it switches. The footer names the desktop
the phone is connected to. A host's icon is a monitor for that desktop, a red
cloud-off while unreachable, Wi-Fi only when the phone and the host are both on
the desktop's LAN (`applyPhoneTransport`), and a cloud otherwise. The focus
menu that switches environments leaves out offline ones.

With more than one host (mesh), each environment heading keeps only its expand
chevron; new session, search, add project and — for remote hosts — **Turn off**
sit behind a swipe on the heading (`HeaderSwipeRow`), and a project heading
swipes to new session and search. Each device's projects scroll in their own
list, sized as on the desktop (`deviceListMaxHeights` over the shared
`shareListRoom`): a device keeps what it needs up to 256px, and the room the
short devices leave goes to the ones that overflow, split evenly. The room is
the drawer's scroll viewport less the rows above the devices, each device
heading and the offline group; when it cannot fit every device at the cap, they
keep the cap and the drawer scrolls. A list that fits has its scroll off, so the
drag stays with the drawer. Session lists inside keep their 256px. Environments
come in the order the desktop lists them (`environment.list`), which the user
arranges by dragging environment headings on the desktop; `environment_list_changed`
tells the phone to read it again. The measured
sizes live on the workspace cache, so a remounted drawer opens at them. With one
host the projects stay in the drawer's own scroll. Turn off is phone-local: `applyMutedEnvironments`
draws the host offline, the phone stops following its feed and reading its
projects, and the set persists per pairing (`mutedEnvironmentsKey`). The host itself
is untouched, and a session already open on it stays open. Project focus sizes each
checkout's session list the same way (`focusListMaxHeights`): the pane less the
rows above, host headings and folded or offline hosts is shared with
`shareListRoom`, so a short list leaves its room to a long one and a single
checkout takes the whole pane. Focusing a project
gathers every host's settled sessions into one **Settled** group pinned below
the active lists (`FocusSettledSection`, at most half the pane, scrolling on its
own), folded until opened. Once more than one host has rows, each gets a
heading with its count that folds its rows and also starts folded; every
checkout's list stays mounted while folded, because it reports the total. The
working device is chosen only from the chip under the new-session title
(`WorkspaceDeviceMenu`): a host with the same repo switches checkout, one that can
clone offers Clone Here, any other opens its projects. The project picker lists
that device's projects only, and the landing shows the project, then one
work-directory chip (`WorkDirChip`) like the desktop `WorkDirIndicator`: the
branch (and dirty dot) on the main checkout, the worktree plan otherwise. It
opens the same Local / Worktree menu as the header indicator
(`WorkspaceDevicePanel`), a popover beside the resident sidebar and the
`workspace-device` page on a phone (`page=Work%20directory` in the preview).
The offline preview's **Hosts: mesh** toolbar toggle renders these states.
Pinned rows are additionally promoted inside a project's list, which the desktop
does not do — a pinned session below the loaded page will not surface until its
page arrives. They carry **no pin glyph**: the Pinned section states it once, and
a badge on the row would say it twice. The Pinned rows are full `SwipeSessionRow`s
themselves, so Unpin is reachable where the pin is visible rather than only in the
project the session happens to live in.

**A horizontal gesture on a container must stand down while a row inside it is
open.** `SwipeRevealScope` (`ui/swipe-reveal-scope.tsx`) is how: the drawer creates
one, provides it around the panel, and `SwipeRow` reports into it. With a row open
a leftward drag means "put this row back", not "close the drawer", and the drawer —
being the ancestor — can only tell by asking. It is ref-backed, not state: the sole
consumer is a gesture predicate and nothing paints it. A list mounted outside any
scope gets a no-op — which is why `WorkspaceSidebar` provides none: a permanent
pane has no competing gesture to stand down.

Connection feedback has exactly one shell location. On a phone it is the second
line under a remote page's native header; local app settings never show desktop
connection or project metadata. Settings owns its card gutters so the shell does
not add another page inset. In the workspace drawer and the
persistent workspace sidebar it is the line under the device at the bottom. It is
never copied into the page-level transient status row. Session headers keep two
facts on that second line: how the phone is reaching the desktop, and which
checkout the session runs in.

- Connection is the same `ConnectionStatusIndicator` / `DeviceStatus` vocabulary the
  device list uses, so the glyph names the *route* — Wi-Fi on the LAN, cloud through
  the relay — and reconnection spells out its backoff (`Reconnecting…`,
  `Retrying in Ns`, warning tone past 8s). It replaced a three-colour dot that could
  not say any of that. A status whose glyph **spins** takes the whole row: the
  project name and the checkout are both dropped, because a moving glyph beside
  static text reads as though the static text were loading too. The condition is
  `describeDeviceStatus(...).spin`, not a list of statuses, so a new animated
  status inherits the behaviour.
- The checkout comes from `describeSessionGit` (`session-git-status.ts`), which
  covers branch, detached HEAD, worktree-on-a-branch, detached worktree, and a
  worktree that was deleted under the session. Two rules there are load-bearing:
  a **local** session shows the *live* project branch (switching branches under a
  running session is allowed, so the snapshot goes stale), a **worktree** session
  shows its live worktree entry's branch or detached HEAD, falling back to the
  snapshot branch until the list loads; and dirty
  counts are local-only, because `git.status` counted the project checkout.
  Only the plain-branch chip is tappable — a worktree cannot switch branches.

`isWorktree` / `worktreePath` / `gitBranch` are host facts, read off the
restore snapshot (`ChatRuntime.worktree`) rather than inferred from the
project path, so they survive a reconnect. `git.status` reports `branch: null` plus
a short `head` on a detached HEAD — never the literal string `HEAD`, which used to
reach the branch picker as a switchable name.
Session restoration/creation, switch-back and turn-end refreshes also read the
project's worktree list; a detached worktree has no snapshot branch to display.

Both halves have an isolated gallery in the offline preview, because the states
worth reviewing are the ones a healthy session never reaches:
`superone://native-preview?page=Session%20status` walks every connection state and
every checkout state through the real `SessionMetaRow`, and
`page=Git%20indicators` does the same for the new-session work-directory chip. Add a state to
either union and add its row there — reproducing a deleted worktree or an 8s
reconnect backoff by hand means breaking the desktop on purpose.

Loading and failure states have the same treatment, because a healthy preview
settles in a frame: `page=Loading%20states` holds the native spinners and error
copy (terminal overlay, folder read, session-list paging, collaboration brief,
MCP status, model refresh, branch switch, busy icon button, running todo) through
the real components on slow or rejecting ports, and the Chat page's **Transcript**
selector (`src/preview/transcript-fixtures.ts`) drives the document's own states —
history paging held or failed, navigation index held or failed, `pendingTurn`,
API retry, compacting, compaction failure, recap — plus the native session-restore
cover. Two rules those states enforce. **The document has exactly two loading
surfaces**: a centred spinner while it has nothing mounted yet, and one
backgroundless `EdgeLoader` at each end of the transcript that every fetch
paints on — history paging, a tick-rail jump (top if the target lies above the
window, bottom if below), the legacy `loadEarlier` path — so two fetches can
never stack two indicators at one spot, which is what the old fixed pill over
the in-flow button did; a failed navigation index shows nothing and is simply
asked for again on the next reach for either edge. And the slash catalog's
loading / error strip is reported only while a `/` query is open, because the
catalog reloads on every new session and harness switch and used to flash above
an empty input.

The composer overlays follow the same rule:
`superone://native-preview?page=Composer%20suggestions` walks every slash and
mention state — searching, failed + retry, no matches, skill-only match, CJK and
truncating labels — through the real `SlashSuggestions` / `MentionSuggestions`
and the real `filterSlashCommands` — including the three directory-browse
states, where the breadcrumb is the only way back out of a nested folder. The
chat page itself carries an **Editor: native / Editor: fallback** toggle,
because the native chip editor and the plain `TextInput` fallback insert and
serialise differently; reviewing only
one of them is how a fallback-only regression ships.

**Do not port the desktop's `--sidebar-*` palette.** It was tried and reverted: in
light mode those tokens are a dark inverted chrome, which at phone width reads as
a second app rather than a panel of this one. The drawer and the workspace sidebar
use the ordinary content neutrals (`surface` / `background` / `muted`), and
`SessionRowContent` takes `surface: 'panel' | 'page'` only so a swiped row can
swap to the opposite neutral while it covers its actions. Harness colour belongs
to the transcript, which gets it through `mobileWebViewTheme`'s `hue` — not to the
shell chrome.
The app root is wrapped in `SafeAreaProvider`; keep screen chrome inside the
`SafeAreaView`. Status-bar style follows the active theme (dark shell → light status
bar, light shell → dark). Do not replace the insets with fixed top/bottom padding:
Android edge-to-edge navigation will cover footer/composer content.


## Shell conventions

- **Tokens, not hex.** Colours, spacing and type come from `src/theme/` (generated from
  `@superone/ui/styles/theme.css` OKLch values plus the per-harness hue from
  `@superone/shared/harness-brand`). No raw hex in components; `styles.ts` is being
  retired. The app **ships dark** (`DEFAULT_THEME_MODE` in `mobile-preferences.ts`);
  `system` is still offered in app settings but is an opt-in, so nothing may assume the
  shell follows the OS appearance. The same token module feeds `setTheme` for the chat
  and terminal WebViews. Language defaults the same way: `systemLocale()` resolves the
  device locale through `resolveSystemLocale`, which answers `en` for anything outside
  `supportedLocales`.
- **Screens live under `src/screens/`**, navigation under `src/navigation/` (React Navigation native stack),
  primitives under `src/ui/`. `App.tsx` stays under 300 lines; state modules stay in
  `src/*-state.ts` with unit tests, as today.
- **Track desktop `main`, not v0.55.2.** Every supported `PermissionRequest.requestKind` (including `session_cleanup_confirm`, `automation_confirm`, `webmcp_trust_confirm`,
  `device_control_confirm`)
  gets a real sheet; create/send works for every `HarnessId` and reads
  `HARNESS_CAPABILITIES` instead of hard-coding harness names.
- Permission mode is a compact selector, never a chip row. Effort is hidden for mapped
  providers (desktop rule).
- Tool rows come from `@superone/chat-view` presenters. `PortableToolRow` falls back to
  `GenericToolRowPresenter` for tools without a presenter, not the target experience; check the relevant presenter and native bridge before declaring a tool supported.
  Desktop mini-app WebViews are not automatically available in the mobile transcript.
