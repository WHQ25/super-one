# Terminal agent tools (`terminal_*`)

SuperOne exposes interactive PTY tabs through four host tools. The tabs live on
the machine that runs the session: a desktop session drives the desktop's PTYs,
a session on a remote node drives that node's PTYs through the same handlers.
The node's raw `terminal.*` RPC is the transport its clients use to show and
type into those tabs; it is not the agent-tool surface.

## 1. Product layering

Commands that finish without further input use the harness shell tool, including
long builds and test suites. Dev servers, watch modes, REPLs, TUIs, SSH and
interactive wizards use a foreground command in a terminal tab. The tab lets the
user see output and type alongside the agent; it survives the tool call and turn.

The agent reads the headless xterm's rendered screen, not raw ANSI output. Ending
a turn cancels pending waits without killing a server. Close agent-opened tabs
when their work ends; keep a server the user asked to leave running.

## 2. Contract ownership

`packages/shared/src/environment/host-action-terminal-descriptors.ts` owns the
schemas. Desktop and node registrations derive from them, and descriptions live
in `packages/shared/src/superone-tool-descriptions.ts`. Chat names are
`mcp__superone__terminal_<verb>`.

## 3. Runtime components

The host-neutral core is `packages/runtime/src/terminal/`
(`@superone/runtime/terminal`); each host supplies its PTYs, rule store and
permission prompt.

| Responsibility | Shared core | Desktop binding (`apps/desktop/src/main`) | Node binding (`apps/cli/src`) |
|---|---|---|---|
| Rendered screen | `terminal-screen.ts` | `terminal/terminal-session.ts`, `pty.ts` | `terminal/manager.ts` |
| Tab as the tools see it | `agent-terminal.ts` (`AgentTerminal`, `TerminalToolHost`) | `TerminalSession`, `TerminalManager` | `NodeTerminalManager.toolHost()` |
| Per-command control | `terminal-control.ts` | — | — |
| Conditions and keys | `terminal-wait.ts`, `terminal-keys.ts` | — | — |
| Tool handlers | `tools.ts` | `mcp/terminal-tools.ts` | `terminal/agent-tools.ts`, `session/host-action-mcp-core.ts` |
| Permission gate and prompt payload | `command-gate.ts` | `mcp/terminal-command-gate.ts`, `terminal-tabs-harness-gate.ts`, `terminal-command-confirm.ts` | `SessionRuntime.requestTerminalCommandConfirm`, `terminalTabsGate` |
| Session rules | `session-rules.ts` | — | — |
| Project rules | shared `terminal-command-rules.ts` | `db/db-terminal-command-rules.ts` | `terminal_command_rules` table, `terminal/agent-tools.ts` |

The host's terminal manager owns the tabs; `terminal_created`, `terminal_exited`
and `terminal_control_changed` synchronize the visible UI.

On a node the four tools are node-local (`NODE_LOCAL_SUPERONE_TOOL_NAMES`): the
node's MCP server runs them in-process and they never become Host Actions on the
controlling desktop. A controller shows the tab through the node's terminal
topics; `TerminalListItem.agentSessionId` docks it in the owning session's
activity panel and `agentControl` marks the controlling command. A desktop that
receives a `terminal_*` Host Action from a node released before this answers
`failed_precondition` and asks for the node to be upgraded.

## 4. Tool surface

| Tool | Contract |
|---|---|
| `terminal_tabs` | `list`, `run`, `attach`, `close`; `run` accepts command, optional rule, cwd, title, size and yieldMs. Reuses an idle tab when supplied. |
| `terminal_snapshot` | Read screen, scrollback, cursor or metadata. Default screen; scrollback tail defaults to 200 and caps at 2000 lines. |
| `terminal_act` | One action or a fail-fast sequence of at most 20: type, key, raw, resize, wait. Can wait for an `expect` after the batch. |
| `terminal_wait_for` | AND-combined text, textGone, idleMs and exited conditions. Returns the screen and whether the conditions were met. |

While experimental mesh is on and this host is in a mesh, the tools carry the
`environmentId` member selector
([remote-node-service.md §19](../architecture/remote-node-service.md#19-device-mesh)).
`localhost` or this host's own id runs here. On a node session host, another
member that offers and grants Agent runs the call on its own PTYs as a Host
Action (`packages/runtime/src/terminal/routed.ts`). That member must grant the
node Agent too. The member resolves each `run` / `attach` to its command, cwd
and tab, keeps no rules of its own for it, and asks the session host through
`invocation.raiseInteraction` with that subject (`terminal`) beside the
question. The session host decides it as it decides a command of its own
(§5); the member runs only the approved command. A member that sends only the
question, and closing a user tab, get the plain `mesh_confirmation` prompt
without a remembered grant. Waiting for that answer has no deadline, and the
action's execution deadline does not count it; interrupt, close, the action
ending or the member disconnecting withdraw the prompt. A
routed caller sees the user's tabs and the tabs it opened. `run` without `cwd`
starts at the root of the member's project with the same repository as the
session's project: the session host names its project's `git:<origin url>`
identity (the claim's `sessionRepoIdentity`, or `repoIdentity` on
`terminal.tool`), and the member takes its most recently active project whose
origin normalizes to the same remote. Without one, or for a project without an
origin, the tab starts in the member's home directory. The reply for a new tab
carries its `cwd`. A desktop session host reaches a node
it dialed with `terminal.tool`. The node checks its own Agent grant to the
member the pairing bound. The first call returns the command to approve and
runs nothing. The desktop decides it as a command of its own (§5), and closing
a user tab there asks without "always allow". The second call runs only that
command. Without a route, another member is refused with an
error before an approval prompt or a tab opens. While the setting is off, or
this host is not in a mesh, the tools carry no `environmentId` property and the
terminal stays on this host.

`run` types into a login shell so the tab remains usable when the command ends.
Its initial size defaults to 120×40, `yieldMs` to 5000 (maximum 30000). It cannot
replace a command already running in a reused tab. `attach` approves the running
command in an existing user tab; there is no grant for a blank shell.

`type` adds Enter unless `enter:false`; named keys support terminal escape
sequences and repeated presses. A batch `wait` is at most 5000ms. Act's condition
timeout defaults to 15000ms and caps at 60000ms; wait-for caps at 120000ms.
`promptReady` is not a schema field: OSC 133 prompt integration is not implemented.
Oversized scrollback spills to a file instead of enlarging the inline result.

## 5. Permissions

Harness admission and command authorization are distinct. Snapshot, act and wait
are statically host-owned; they drive a command already approved. `terminal_tabs`
is excluded from static auto-allow so a harness can review a new command.

`HARNESS_CAPABILITIES[harness].terminalCommandApproval` selects where the common
gate runs: at the harness permission callback for Claude, Codex, ACP, OpenCode
and DeepSeek, or in the executor for Cursor custom tools. A harness that clears
a command itself need not trigger a second dialog. When the host gate is called,
it checks remembered rules before asking through a `terminal_command_confirm`
permission request.

The approval subject is the command, cwd and tab, not unrestricted access to a
terminal. Choices are once, matching commands for this session, or matching
commands in this project. Rules are JavaScript regexes matched against the whole
normalized command. A supplied rule must be valid and match; otherwise the gate
derives one, keeping compound/quoted/delegated commands narrow. Session rules
are in memory; project rules live in the database of the host that runs the
session, across harnesses, and are never written to Claude settings. Desktop
project rules are editable in terminal settings; a node's project rules are keyed
by the project path on that node and have no settings page yet.

A command routed to another mesh member is decided on the session host the
same way. A `run` is decided where a local one is: the harness permission layer
sees the call, so Claude's auto mode can clear it, and when the harness asks,
`gateTerminalTabsCall` answers with the member's rules or the terminal prompt.
That prompt names the member (`input.host`), and its cwd is the call's `cwd` or
the member's default. When the member then asks the session host before running
it (`invocation.raiseInteraction`), a `run` for a `harness`-layer harness is
already decided (`routedRunDecidedByHarness`) and passes without a second
prompt. An `attach` names a command only the member sees, and an `executor`
harness asks no one first, so those are decided when the member asks: the
member-scoped rules, then the terminal prompt. The mode skip there mirrors the
local prompt on that host: on a node, `acceptEdits`, `dontAsk` and
`bypassPermissions` skip it for a harness whose permission layer reviews
commands; on a desktop, where the harness applies its own mode before asking,
`bypassPermissions` does. The routed prompt has no deadline on either host.

Remembered rules for a member are kept under keys scoped to it
(`memberTerminalRuleKey`, `<key> @ <member environment id>`), so a rule for a
command on the node covers neither the Mac nor another member, and this host's
own rules do not cover the member. Desktop terminal settings list such project
rules as a group of their own under that key.

On a node the prompt is a `terminal_command_confirm` permission on the session's
own permission path (`SessionRuntime`): it is queued, durable and settled once
like any other permission, and interrupt or close withdraws it. A harness
request for `terminal_tabs` that carries the call's arguments is answered by the
gate before the name-level "always allow"; without arguments (a harness that
passes only the permission key) the generic prompt answers. The node's
`acceptEdits`, `dontAsk` and `bypassPermissions` modes skip the prompt, as they
do for every other tool there.

Control lasts while the approved command is running. When it exits, act is
rejected with `command_exited`; another command requires another `run`. A user
can type concurrently. `takeOver()` explicitly revokes control for callers that
need it, but there is no takeover button in the current terminal UI.

Agent-opened tabs are scoped to their owning session. Reading a user tab requires
attach first. Closing an agent-opened tab needs no additional confirmation;
closing a user tab asks once without an always-allow option. Decline, cancel and
timeout produce neutral rejected/cancelled results and are not invitations to
retry the request.

## 6. Command lifetime and waits

`TerminalControl` observes the PTY foreground process every 200ms. It records a
command leaving the shell and releases the grant when the shell returns. A
startup grace period plus output quietness handles commands too short to observe
between polls. `TerminalSession` also revokes control when the PTY exits.

Idle is lack of output, not proof of successful completion. A ready banner is
usually the useful condition for a server; foreground return is the command
boundary. OSC 133 markers and a Windows-specific foreground fallback are not
implemented, so the documentation must not promise prompt-ready or reliable
Windows command-boundary detection. A shell's continued life is not the exit
status of the command typed into it.

## 7. UI and ownership

Desktop `TerminalToolBlock.tsx` summarizes the operation and returned screen;
clicking a tab reference reveals the activity tab. `agentSessionId` keeps agent
tabs in the owning session's activity panel instead of the bottom project panel.
`materializeOwnedTerminalTabs` restores those tabs when the session opens.
A tab opened for another mesh member's session is owned by
`routedTerminalOwner` (`mesh:<member environment id>:<session id>`, in
`@superone/shared/remote-resource-key`); the desktop's `terminalLayoutOwner`
maps it to that session as the desktop shows it, whether the session is the
desktop's own or a connected node's, and docks it by that owner rather than by
its cwd. A member the desktop does not show docks it nowhere.
The activity tab shows the controlling command while the grant is active.

Mobile chat has a terminal presenter in `packages/chat-view/src/presenters/`;
it does not fall back solely to generic MCP text. Terminal results are preserved
by the mobile event projection so their structured screen data remains usable.

## 8. Verification and limitations

Colocated tests cover descriptor/admission consistency, command rules, rejected
confirmations, control release, key encoding, waits and handler behavior on the
desktop, and node-local execution, the node approval path and stale Host Action
claims for a node (`apps/cli/src/terminal/agent-tools.test.ts`).
Desktop terminal ToolBlock stories cover the visual states; the portable
presenter has its own tests. These are the affected checks for contract changes.

On a node, `run` does not return a layout hint for the new tab, and a tab's title
does not follow the program's title sequence. Prompt markers, per-tab recordings
and process resource metrics are outside the current tool contract. Add them only
with their runtime behavior, permission boundary and presentation covered together.
