# SuperBot

Status: draft · Updated: 2026-11-28
Plan: [superbot.md](../plans/superbot.md) (drafted alongside; execution starts once this is accepted)

A **Bot** is a persistent digital worker: an agent with a personality, a
memory, a computer of its own and the means to act without being asked. Bots
are the one kind of named agent in SuperOne and replace saved Agent Profiles
([agent-profile.md](agent-profile.md)).

## 1. What the user gets

| | Session (today) | Bot |
|---|---|---|
| Bound to | One project | Its own home on its own computer |
| Lifetime | One task | Open-ended: one Home Thread, restarted with `/new` |
| Continuity | The transcript | Files: who the user is, who the bot is, what it has learned |
| Starts work | The user sends a message | The user, a schedule or a heartbeat |
| Approvals | The user is present | The user is elsewhere: prompts wait, reach the user, expire |
| Where it writes | The user's checkout | Its home and its own checkouts of authorized repositories |

How it feels to use:

1. **A main bot is always there.** It is an ordinary bot with one extra
   ability: managing other bots. "Make me a bot that watches CI" is said to
   the main bot, which drafts the bot and raises a confirm card.
2. **Bots live in a sidebar group**, one row each, with an unread count.
   Opening a row opens the bot's Home Thread.
3. **A bot works on its own.** Routines and heartbeats wake it. Heavy work
   runs in background sessions that leave a result card in the Home Thread.
4. **Nothing rings when a bot finishes.** The unread count is the signal, as
   it is for sessions. A bot reaches out only when it urgently needs the user.
5. **Approvals are asynchronous.** A bot that needs permission pauses and
   reaches the user; an unanswered request expires after 24 hours.

The home, the files and the schedule are prompt engineering and small host
tools. The hard part is **isolation**: a bot is only useful unattended if it
rarely has to ask, and it can only be allowed to ask rarely if what it can
damage is small (§5).

## 2. Decisions

| Topic | Decision |
|---|---|
| Named agent | Bot only. Saved Agent Profiles are removed (§8) |
| Main bot | Created with the feature, cannot be deleted. Same as any bot plus the management tools |
| Tools | Every tool this feature adds is available in bot sessions only (§4) |
| Managing bots | Only the main bot. Each create, change or delete raises a confirm card |
| Personality | `SOUL.md`, one per bot, full text in the system prompt |
| The user | `USER.md`, one file shared by all bots, full text in the system prompt |
| Memory | One OKF folder per bot. Its index goes into the system prompt; notes are read on demand |
| Finished work | No notification. The bot's row shows an unread count from the existing read receipts |
| `notify_user` | For when the bot urgently needs the user. Routed to the channels the user configured |
| Publishing | No tool. The system prompt states the rules; the existing permission prompt is the gate |
| Isolation | A bot is assigned a computer. It never runs `bypassPermissions` on the user's own machine |

Non-goals for the first release: team bots, templates, a task board, bots
dispatching work to each other, external chat channels as an input.

## 3. Files and prompt

```
$SUPERONE_HOME/bots/
  USER.md                 who the user is: name, timezone, language, preferences, standing rules
  <botId>/                BOT_HOME
    SOUL.md               this bot's personality and role
    memory/               OKF bundle
      index.md            one line per note: name and description
      <topic>.md          a note: frontmatter + Markdown
    work/                 Home Thread cwd; scratch and artifacts
    projects/<project>/<checkout>/     the bot's own checkouts (§5)
```

On every session create and resume the host appends, in this order:

1. `SOUL.md`, in full.
2. `USER.md`, in full.
3. The bot protocol: when to use memory, when to reach the user, the rules
   for pushing and opening pull requests.
4. `memory/index.md`, labelled as notes to consult, not instructions.

The append is fixed for that launch. A note written mid-session is on disk
and known to the bot that wrote it; the prompt does not change, so the
provider's prompt cache survives a thread meant to live for weeks.

- `USER.md` exists because some facts must be in front of every bot on every
  turn without the bot deciding to look them up, and the user should not have
  to repeat them to each bot. It has a size cap.
- `SOUL.md` is what makes bots differ. It is seeded when the bot is created.
  The user can edit it, and so can the bot, from its Home Thread; each change
  shows a row with undo. It is not a permission boundary: what a bot may
  touch is enforced by its computer, whatever its soul says.
- Memory reuses the store that already backs `browser_memory_*`
  (`packages/runtime/src/fs/interaction-memory.ts`, `okf-note.ts`): topics,
  descriptions, revisions, `index.md`. Only the root differs.
- No `CLAUDE.md` or `AGENTS.md` is written under `bots/`. Harnesses load those
  from `cwd` and its parents, which would inject text twice.
- The bot's write roots are `work/` and its active checkout. `SOUL.md`,
  `USER.md` and `memory/` sit outside them and change only through the tools.

## 4. Agent tools

All bot-only. `agent_profile_list`, `agent_profile_apply` and
`agent_profile_delete` are removed.

| Tool | Does | Who |
|---|---|---|
| `bot_list` | Lists bots with their state | Main bot |
| `bot_apply` | Creates or changes a bot. Confirm card with the full definition or a field diff | Main bot |
| `bot_delete` | Deletes a bot. Confirm card | Main bot |
| `bot_memory_read` | No topic: the index. A topic: its Markdown and revision. Also reads `soul` and `user` | Every bot |
| `bot_memory_write` | Creates or updates a note (`topic`, `description`, `content`, `expectedRevision`, `status`). Writes `soul` and `user` from the Home Thread only | Every bot |
| `notify_user` | Reaches the user when the bot cannot continue without them (§7) | Every bot |

`automation_apply` gains two inputs for routines: the bot, and whether the
run happens in the Home Thread or in a background session. A bot manages its
own routines from its Home Thread.

Background runs read untrusted material (web pages, mail, issue text). They
may read memory and add notes; they cannot rewrite `SOUL.md` or `USER.md` or
change the schedule.

## 5. The bot's computer

A bot is assigned a computer when it is created. The choice fixes where it
runs, what it can reach and how much it may do without asking.

| | This machine | Local sandbox | Remote host |
|---|---|---|---|
| Runs in | An OS sandbox on the user's machine | A managed container or microVM on the user's machine | A paired CLI node |
| Can write | Its `work/` and its active checkout | Its mounted `work/` and `projects/` | That host's bot home |
| The user's files and credentials | Present; credential stores unreadable | Absent | Absent |
| Highest permission mode | `acceptEdits` with sandbox auto-allow | `bypassPermissions` | `bypassPermissions` |
| A display of its own | No | Optional | The machine's own |
| Always on | While the desktop is awake | While the desktop is awake | Yes, once the bot lives on the node |
| Release | First | Later | Later |

### This machine

- **Allowlist.** Repositories are authorized on the confirm card. Work on any
  other path is refused before a session starts.
- **Own checkout.** Project work runs in a worktree at
  `BOT_HOME/projects/<project>/<epoch>-<shortHash>` on a branch
  `bot/<slug>/<topic>`, never in the user's checkout or `~/.worktrees`.
  `planNewWorktreePaths` gains a root input; the rest of the worktree
  lifecycle is reused.
- **Sandbox.** The session starts confined: writes only to the roots above;
  no reads of `~/.ssh`, `~/.aws`, forge and cloud CLI config, browser
  profiles, the SuperOne database or Keychain. Inside, edits and local
  commands auto-allow. If the sandbox cannot start, the session does not
  start; today a sandboxed Claude session falls back to running unconfined.
- **Two routes to a sandbox.** A harness with its own (Claude, Codex, dsh) is
  given explicit roots. A harness without one is launched inside an OS
  sandbox by the host. A harness that supports neither is still allowed, with
  no auto-allow: every write asks.
- **Leaving the sandbox.** `git push` and `gh pr create` fail inside it,
  because the credentials are unreadable. The harness then asks to run that
  command outside the sandbox, which is an ordinary permission prompt showing
  the exact command, answered asynchronously (§7). The system prompt carries
  the rules: push only `bot/<slug>/…` branches, open a pull request instead of
  merging, never force-push.
- **Host tools.** `terminal_*`, `computer_*` and `browser_*` act on the user's
  real machine outside the sandbox. They keep their confirmations.

A linked worktree shares the main repository's `.git`, which also holds
`hooks/` and `config`. The write roots therefore name exact paths:

| Path under `<main>/.git` | Bot access |
|---|---|
| `worktrees/<id>/` except `config.worktree` | write |
| `objects/` | write |
| `refs/heads/bot/<slug>/`, `logs/refs/heads/bot/<slug>/` | write |
| `hooks/`, `config`, `info/`, `config.worktree`, other refs, `packed-refs` | never |

Writable `objects/` lets a hostile process delete loose objects: damage that
is recoverable from the remote, not silent. An isolated clone avoids the
shared `.git` altogether, at the cost of an explicit fetch-back; whether this
machine should use one is open (§10).

### Local sandbox

A managed sandbox is a node like any other: it runs `@superone/cli`, pairs
with the desktop and is addressed by `environmentId`. Two backends: Docker
Sandboxes (`sbx`: a microVM per sandbox, a host-side credential proxy, network
presets) where it runs, and a plain container elsewhere.

- Mounts: `BOT_HOME/work` and `BOT_HOME/projects` only. Repositories are
  isolated clones, since a worktree's `.git` pointer names a host path.
- No host home, no SSH agent, no Docker socket. Egress is closed until a
  policy is applied.
- With the user's files and credentials absent, the user may allow
  `bypassPermissions` inside it. A sandbox given its own forge credential can
  push without asking.
- Optional GUI image (`Xvfb`, a light window manager, `noVNC`): the bot drives
  its own display instead of the user's pointer, and the user can take over
  from an embedded view for a login or CAPTCHA. This needs a Linux
  `computer_*` adapter and node-local browser tools.

### Remote host

The bot is bound to a paired node. The machine is the boundary. Its
`projects` are paths on that host.

For both later kinds the desktop stays the control plane (definition, files,
schedule, reaching the user) and the bot's computer only executes. A bot that
lives entirely on a remote node, and so runs while the desktop sleeps, is a
further step.

## 6. Working unattended

- **Home Thread.** One per bot, `cwd = BOT_HOME/work`. `/new` rotates it; the
  old one stays in the bot's history. Changing the bot's harness rotates it
  too, and keeps everything else.
- **Routines.** An automation that belongs to a bot. It runs either in a
  fresh background session or in the Home Thread. Minimum interval 15
  minutes; switched off after ten consecutive failures; a routine never
  overlaps itself.
- **Heartbeat.** A routine in the Home Thread with a checklist prompt. If the
  thread is busy, waiting on the user or in error when it is due, the
  heartbeat is skipped, not queued.
- **Results.** When a background run ends the host appends a result card to
  the Home Thread (visible to the user, not in the model's context) and
  queues a short digest. The next Home Thread turn carries pending digests as
  data. The bot is not woken just to read a result.
- **Quiet turns.** A heartbeat that changed nothing folds into one compact
  row.
- **Sleep.** macOS wakes briefly with the lid closed. Scheduled work starts
  only in a full wake (`pmset -g systemstate` reports `Graphics`), waits two
  minutes after waking, and all bot deadlines count awake time only. A run
  cut short by sleep is retried, not reported as a failure.

## 7. Reaching the user

**Unread count.** Bot turns raise no `completed` notification. The bot's row
shows how many turns and result cards the user has not seen, computed from
the read receipts sessions already keep.

**`notify_user`** is for the moment a bot cannot proceed without the user: a
decision only they can make, a login, something about to go wrong.

```ts
notify_user({ message: string })
```

- The host routes it to the channels the user configured, not the agent:
  desktop banner, phone push, an IM account, later SMS or a call. Channels
  are `NotificationChannel` implementations, the interface the desktop banner
  already uses.
- The sender shown is the bot's name, set by the host. The message links to
  the Home Thread.
- A small per-bot allowance stops a looping bot from flooding a phone.
- The first release has the desktop banner and the phone while connected.
  Phone push needs the relay to hold device tokens; IM needs an integration.

**Approvals.** Today a session is attended (prompts wait forever) or
unattended (prompts are denied at once). A bot session is neither: the prompt
parks the run in the existing permission waiter and goes out through the same
channels as `notify_user`. After 24 hours of awake time the host denies it
with a message the model can act on. The bot's row shows "waiting for you".

## 8. Agent Profile is retired

"Profile" names three things in the code. One goes away.

| Piece | Decision |
|---|---|
| Saved Agent Profile: `config.profile`, the `agent_profile_*` tools, the confirm card, the Settings page, approval fingerprints, the experimental flag | Removed. Existing saved profiles become bots once: name and description carry over, instructions become `SOUL.md` |
| Collaboration launch targets (`SessionAgentProfile`): how `@claude` and `session_collab_*` name a harness | Kept |
| Launch-defaults resolver and harness option catalog | Kept, moved to neutrally named modules, reused for a bot's runtime |

A bot is not a provider row. `session_providers` goes back to one base row
per harness; a bot session runs on that row and carries `sessions.bot_id`.

## 9. Data model

```ts
// packages/shared/src/bot.ts
export interface BotSpec {
  version: 1
  name: string
  description: string
  avatar?: { emoji: string; color?: string }
  runtime: {
    harnessId: HarnessId
    acpAgentId?: string
    apiProviderId?: string | null
    model?: string
    effort?: string
    options?: AgentProfileOptions
    permissionMode?: PermissionMode
  }
  computer:
    | { kind: 'host' }
    | { kind: 'sandbox'; environmentId: string }
    | { kind: 'remote'; environmentId: string }
  /** Repositories on that computer the bot may work in. */
  projects?: string[]
}
```

Everything in `BotSpec` changes only through the confirm card; adding a
repository, changing the computer or raising the permission mode is
highlighted. `SOUL.md`, `USER.md` and memory are files, not part of the spec.

| Table / column | Purpose |
|---|---|
| `bots (id, slug, name, is_main, spec_json, home_project_id, home_session_id, paused_at, created_at, updated_at)` | One row per bot |
| `bot_digests (id, bot_id, automation_id, run_session_id, status, summary, created_at, delivered_at)` | Results waiting for the next Home Thread turn |
| `projects.owner_bot_id` | The bot's home as a project row no project list shows |
| `sessions.bot_id` | A bot-owned session, listed under the bot instead of a project |
| `automations.bot_id`, `automations.run_target` | Routines |

All additive.

## 10. Open questions

1. **Worktree or clone on this machine.** Decide after a spike shows whether
   the `.git` path table holds under each sandbox route.
2. **Push without asking on this machine** would mean letting the sandbox
   read the user's git credentials, which gives an injected bot every
   repository the user can reach. Proposed: not on this machine; a sandbox or
   remote computer with its own credential is the way to get it.
3. **Who may write `USER.md`.** Proposed: any bot from its Home Thread, with
   undo. Or the main bot only?
4. **Which channels first** after the desktop banner: phone push or an IM?
5. **`sbx` as the preferred sandbox backend.** It is a third-party CLI with
   experimental parts and no documented GUI. Decide after a spike.
6. **Default-harness launch pre-approval** sits behind the Agent Profile flag
   today. Proposed: keep it under a setting of its own name.

## 11. What existing bots showed

Read from source: Orca, nightly-labs OpenBot and CopilotKit OpenBot (whose
server is closed; its docs and API spec were read instead).

- All three have one named agent and no reusable profile beside it.
- None isolates a local bot by default: two run with full access in the
  user's files, the third moves everything into a container.
- All three park an unattended approval with no deadline, which blocks the
  lane until someone notices.
- "Stay quiet" tokens (`NO_REPLY`, `[SILENT]`) depend on the model
  remembering them. Needing no action to stay quiet avoids that.
- Orca and OpenBot both hand a routine's result to the bot's next turn
  instead of waking it. Orca's full-wake check is the one adopted in §6.
- The Claude SDK sandbox accepts explicit write roots, and other CLIs can be
  confined by wrapping the process. Both are in production in OpenBot.
