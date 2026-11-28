# SuperBot

Status: draft · Updated: 2026-11-28
Plan: [superbot.md](../plans/superbot.md) (drafted alongside; execution starts once this is accepted)

A **Bot** is a persistent digital worker: an agent with a personality, a
memory, a home of its own and the means to act without being asked. Bots are
the one kind of named agent in SuperOne and replace saved Agent Profiles
([agent-profile.md](agent-profile.md)).

## 1. What the user gets

| | Session (today) | Bot |
|---|---|---|
| Bound to | One project | Its own home |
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

## 2. Decisions

| Topic | Decision |
|---|---|
| Named agent | Bot only. Saved Agent Profiles are removed (§8) |
| Main bot | Created with the feature, cannot be deleted. Same as any bot plus the management tools |
| Tools | Four, all available in bot sessions only (§4) |
| Managing bots | Only the main bot. Each create, change or delete raises a confirm card |
| Personality | `SOUL.md`, one per bot, full text in the system prompt |
| The user | `USER.md`, one file shared by all bots, full text in the system prompt |
| Memory | One OKF folder per bot. The host builds its index into the system prompt; the bot reads and writes notes with its harness's own file tools |
| Editing those files | Free. A bot edits its soul, the shared user file and its notes like any file |
| Finished work | No notification. The bot's row shows an unread count from the existing read receipts |
| `notify_user` | For when the bot urgently needs the user. Routed to the channels the user configured |
| Publishing | No tool. The system prompt states the rules |
| Where a bot runs | This machine by default, with no sandbox: most local bots do not need one. A sandbox or a remote host is a separate computer with its own credentials |

Non-goals for the first release: team bots, templates, a task board, bots
dispatching work to each other, external chat channels as an input.

## 3. Files and prompt

```
$SUPERONE_HOME/bots/
  shared/
    USER.md               who the user is: name, timezone, language, preferences, standing rules
  <botId>/                BOT_HOME, the Home Thread's cwd
    SOUL.md               this bot's personality and role
    memory/               OKF bundle
      index.md            rebuilt by the host: one line per note
      <topic>.md          a note: frontmatter (title, description) + Markdown
    projects/<project>/<checkout>/     the bot's own checkouts (§5)
```

On every session create and resume the host appends, in this order:

1. `SOUL.md`, in full.
2. `USER.md`, in full.
3. The bot protocol: where its files are and how notes are written, when to
   reach the user, the rules for pushing and opening pull requests.
4. The memory index, labelled as notes to consult, not instructions.

- **No memory tools.** The bot uses the file tools every harness already has.
  The protocol tells it the folder, the note format and to keep each note's
  `description` accurate.
- **The host owns the index.** At launch it scans `memory/*.md`, reads each
  note's frontmatter with the existing OKF parser
  (`packages/runtime/src/fs/okf-note.ts`), writes `index.md` and injects it. A
  note with no usable frontmatter is listed by file name. The bot never has
  to maintain the index, and a forgotten update cannot hide a note.
- **The append is fixed for a launch.** A note written mid-session is on disk
  and known to the bot that wrote it. The prompt does not change, so the
  provider's prompt cache survives a long-lived thread.
- **Caps.** `SOUL.md` 20,000 characters, `USER.md` 4,000, the index 20,000.
  A file over its cap keeps its head and tail around a marker, and the prompt
  tells the bot to read the file itself; an index over its cap ends with a
  count of notes not listed. These are OpenClaw's limits, which have held up
  in use.
- **`USER.md`** holds what every bot needs on every turn without deciding to
  look it up, so the user says it once. It is written as short directives
  ("Always…", "Never…", "Prefer…") that are replaced in place when a
  preference changes; history belongs in a memory note.
- **`SOUL.md`** is what makes bots differ. It is seeded when the bot is
  created; after that the bot and the user both edit it freely. The one rule,
  taken from OpenClaw's template: a bot that changes its soul says so.
- Every bot session gets `BOT_HOME` and `bots/shared` as additional working
  directories, so a background session whose cwd is a project checkout can
  still write a note.
- No `CLAUDE.md` or `AGENTS.md` is written under `bots/`. Harnesses load those
  from `cwd` and its parents, which would inject text twice.

## 4. Agent tools

All bot-only. `agent_profile_list`, `agent_profile_apply` and
`agent_profile_delete` are removed.

| Tool | Does | Who |
|---|---|---|
| `bot_list` | Lists bots with their state | Main bot |
| `bot_apply` | Creates or changes a bot, including its initial soul. Confirm card with the full definition or a field diff | Main bot |
| `bot_delete` | Deletes a bot. Confirm card | Main bot |
| `notify_user` | Reaches the user when the bot cannot continue without them (§7) | Every bot |

`automation_apply` gains two inputs for routines: the bot, and whether the
run happens in the Home Thread or in a background session. A bot manages its
own routines from its Home Thread.

## 5. Where a bot runs

A bot is assigned a computer when it is created.

| | This machine | Sandbox | Remote host |
|---|---|---|---|
| What it is | The user's machine, as the user | A managed local container or microVM | A paired CLI node |
| Sandbox | None by default | The environment itself | The machine itself |
| Credentials | The user's | Its own, configured in the sandbox | Its own |
| Permissions | A normal session's: the mode chosen for the bot | Up to `bypassPermissions` | Up to `bypassPermissions` |
| A display of its own | No | Optional | The machine's own |
| Always on | While the desktop is awake | While the desktop is awake | Yes, once the bot lives on the node |
| Release | First | Later | Later |

### This machine

A local bot is a session with a home. It is not sandboxed, and it acts with
the user's credentials.

- **Authorized repositories.** Listed on the confirm card. The host creates
  bot checkouts only for those; adding one is a change the user confirms.
- **Own checkout.** Project work runs in a worktree at
  `BOT_HOME/projects/<project>/<epoch>-<shortHash>` on a branch
  `bot/<slug>/<topic>`, never in the user's checkout or `~/.worktrees`.
  `planNewWorktreePaths` gains a root input; the rest of the worktree
  lifecycle is reused. The user's working tree and branches stay as they
  were.
- **Permissions.** The bot's permission mode is chosen on the confirm card
  from the modes its harness offers, like any session. The default is the
  user's normal default, not `bypassPermissions`; choosing that on this
  machine is allowed and shown as a warning. The harness's existing sandbox
  toggle remains available as a bot setting; nothing new is built for it.
- **Pushing.** With the user's credentials present, `git push` and
  `gh pr create` simply work, subject to the permission mode. The system
  prompt carries the rules: push only `bot/<slug>/…` branches, open a pull
  request instead of merging, never force-push.
- **What is and is not enforced.** The host decides where a bot session
  starts and which repositories get a checkout. Staying inside that checkout
  afterwards is the bot following its instructions and its permission mode,
  not a wall. A bot that must be walled in belongs on a sandbox.

### Sandbox

For a bot that should run with few or no prompts, or that should not be able
to reach the user's files at all. A managed sandbox is a node like any other:
it runs `@superone/cli`, pairs with the desktop and is addressed by
`environmentId`. Two backends: Docker Sandboxes (`sbx`: a microVM per
sandbox) where it runs, and a plain container elsewhere.

- Mounts: `BOT_HOME` and `bots/shared` only. Repositories are clones inside
  the bot's home, since a worktree's `.git` pointer names a host path.
- **Its own credentials.** The user signs in to the model provider and the
  forge inside the sandbox, or gives it tokens made for it. Nothing is taken
  from the host: no home directory, no SSH agent, no Docker socket.
- With the user's files and credentials absent, `bypassPermissions` inside it
  is a reasonable choice.
- Optional GUI image (`Xvfb`, a light window manager, `noVNC`): the bot drives
  its own display instead of the user's pointer, and the user can take over
  from an embedded view for a login or CAPTCHA. This needs a Linux
  `computer_*` adapter and node-local browser tools.

### Remote host

The bot is bound to a paired node and uses that machine's credentials. Its
home and repositories are on that host.

For both later kinds the desktop schedules the bot and reaches the user, and
the bot's computer executes. A bot that lives entirely on a remote node, and
so runs while the desktop sleeps, is a further step.

## 6. Working unattended

- **Home Thread.** One per bot, `cwd = BOT_HOME`. `/new` rotates it; the old
  one stays in the bot's history. Changing the bot's harness rotates it too,
  and keeps everything else. The Home Thread is not a stored pointer: it is
  the bot's newest session marked as a home session, created on demand when
  there is none, so a cleaned-up or deleted session cannot leave a bot
  without one.
- **Routines.** An automation that belongs to a bot. It runs either in a
  fresh background session or in the Home Thread. Minimum interval 15
  minutes; switched off after ten consecutive failures; a routine never
  overlaps itself.
- **Heartbeat.** A routine in the Home Thread with a checklist prompt. It is
  off until the user or the bot turns it on. If the thread is busy, waiting
  on the user or in error when it is due, the heartbeat is skipped, not
  queued.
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
decision only they can make, a login, something about to go wrong. None of
the five products in §11 has such a path: urgency there is a prompt
convention on top of ordinary messages, or a badge.

```ts
notify_user({ message: string })
```

- The host routes it to the channels the user configured, not the agent:
  desktop banner, phone push, an IM account, later SMS or a call. OpenClaw
  ships each of these as a separate agent tool (chat message, device
  notification with a priority, outbound call); here they are channels behind
  one tool, `NotificationChannel` implementations like the desktop banner.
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
    sandboxMode?: SandboxMode
  }
  computer:
    | { kind: 'host' }
    | { kind: 'sandbox'; environmentId: string }
    | { kind: 'remote'; environmentId: string }
  /** Repositories on that computer the bot gets checkouts of. */
  projects?: string[]
}
```

Everything in `BotSpec` changes only through the confirm card; adding a
repository, changing the computer or raising the permission mode is
highlighted. `SOUL.md`, `USER.md` and memory are plain files, not part of the
spec.

| Table / column | Purpose |
|---|---|
| `bots (id, slug, name, is_main, spec_json, home_project_id, paused_at, created_at, updated_at)` | One row per bot |
| `bot_digests (id, bot_id, automation_id, run_session_id, status, summary, created_at, delivered_at)` | Results waiting for the next Home Thread turn |
| `projects.owner_bot_id` | The bot's home as a project row no project list shows |
| `sessions.bot_id`, `sessions.bot_role` | A bot-owned session, listed under the bot instead of a project. `bot_role` is `home` or `run` |
| `automations.bot_id`, `automations.run_target` | Routines |

All additive.

## 10. Open questions

1. **Which channels first** after the desktop banner: phone push or an IM?
2. **`sbx` as the preferred sandbox backend.** It is a third-party CLI with
   experimental parts and no documented GUI. Decide after a spike.
3. **Default-harness launch pre-approval** sits behind the Agent Profile flag
   today. Proposed: keep it under a setting of its own name.
4. **Approval deadline.** 24 hours of awake time is proposed. OpenClaw
   expires an approval after 30 minutes and Hermes after 5, both denying;
   they can afford to because the user is reachable in a chat app. Shorten
   it once phone push or an IM channel exists?
5. **A first-conversation ritual.** OpenClaw's new agent opens by asking what
   to call it and what its manner should be, then writes its own soul.
   Should a new bot do that in its first Home Thread turn, or is the soul the
   main bot drafts enough?
6. **Bot files on a remote host.** They live where the bot runs, so the node,
   not the desktop, must build the prompt there. Settled when that phase is
   planned.

## 11. What existing bots showed

Read from source: Orca, nightly-labs OpenBot, CopilotKit OpenBot (whose server
is closed; its docs and API spec were read instead), OpenClaw and Hermes
Agent.

- **One named agent.** All five have one, with no reusable profile beside it.
  Hermes's desktop "Bot Mode" is the closest to this proposal: a bot is an
  isolated home with its own soul, memory and schedule, and one permanent
  chat.
- **A main agent.** OpenClaw has a default `main` agent; another agent is
  created on an agent's request only after the operator approves, which is
  the main bot and confirm card of §1.
- **Soul and user files.** OpenClaw and Hermes both inject `SOUL.md` in full.
  OpenClaw's is "yours to evolve"; Hermes requires approval for every edit.
  OpenClaw can share one `USER.md` across agents with its own small budget;
  Hermes keeps one per profile.
- **Memory.** OpenClaw's agents write plain Markdown with ordinary file tools
  and search it on demand. Hermes puts only skill names and descriptions in
  the prompt and loads the body on request, the pattern §3 uses for notes.
  Both fix the prompt at session start to keep the prompt cache.
- **Unsandboxed by default.** Orca, OpenBot, OpenClaw and Hermes all run a
  local agent on the host as the user. A sandbox is an optional backend, and
  OpenClaw gives it none of the host's credentials. CopilotKit alone puts
  every bot in a container.
- **Approvals.** Orca and both OpenBots park an unattended approval with no
  deadline. OpenClaw and Hermes forward it to chat, expire it and deny.
- **Quiet.** Every product that delivers scheduled output to a chat needs a
  "stay quiet" token (`NO_REPLY`, `[SILENT]`, `HEARTBEAT_OK`) that depends on
  the model remembering it. Delivering nothing and counting unread avoids
  the token. OpenClaw ships its heartbeat switched off and runs it only when
  the agent is idle.
- **Results.** Orca and OpenBot hand a routine's result to the bot's next
  turn instead of waking it. Orca's full-wake check is the one adopted in §6.
- **A stored pointer to the permanent chat is fragile.** Hermes records five
  regressions from one and now identifies the chat by a property of the
  session, as §6 does.
