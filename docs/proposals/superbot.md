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
| Approvals | The user is present | Rare by default. One that is needed waits for the user, however long |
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
5. **Approvals are rare and patient.** A bot runs in a permissive mode, so
   most work needs none. One that is needed pauses the bot, reaches the user
   and waits; it never expires.
6. **A bot gets better at its job.** It reviews its own work and writes down
   what will help next time. Everything it knows lives in its home folder, so
   moving that folder to another machine moves the bot.

## 2. Decisions

| Topic | Decision |
|---|---|
| Named agent | Bot only. Saved Agent Profiles are removed (§8) |
| Main bot | Created with the feature, cannot be deleted. Same as any bot plus the management tools |
| Tools | Five, all available in bot sessions only (§4) |
| Managing bots | Only the main bot. Each create, change or delete raises a confirm card |
| Personality | `SOUL.md`, one per bot, full text in the system prompt |
| The user | `USER.md`, one file shared by all bots, full text in the system prompt |
| Memory | One OKF folder per bot, holding everything it knows, including what it learns about sites, apps and repositories. The host builds its index into the system prompt; the bot reads and writes notes with its harness's own file tools |
| Portability | `BOT_HOME` is the bot. It is plain Markdown and does not depend on SuperOne's own memory stores |
| Own tools | A bot has its own MCP servers, skills and mini-apps, kept in its home. It sets them up itself, and the host reloads them when a turn ends |
| Work sessions | A bot starts and manages sessions the way a parent session does. They always run inside the bot's own environment, and they show "Task from" the bot |
| Group chat | Rooms where the user and several bots talk. A new store, not the collaboration mailbox |
| Self-learning | On by default. A review after work saves facts, procedures and the user's corrections as notes |
| Approvals | Permissive mode by default. A request that is raised never expires |
| Editing those files | Free. A bot edits its soul, the shared user file and its notes like any file |
| Finished work | No notification. The bot's row shows an unread count from the existing read receipts |
| `notify_user` | For when the bot urgently needs the user. Routed to the channels the user configured |
| Publishing | No tool. The system prompt states the rules |
| Where a bot runs | This machine by default, with no sandbox: most local bots do not need one. A sandbox or a remote host is a separate computer with its own credentials |

Non-goals for the first release: team bots, templates, a task board,
external chat channels as an input.

## 3. Files and prompt

```
$SUPERONE_HOME/bots/
  shared/
    USER.md               who the user is: name, timezone, language, preferences, standing rules
  <botId>/                BOT_HOME, the Home Thread's cwd
    bot.json              mirror of the bot's definition
    SOUL.md               this bot's personality and role
    memory/               OKF bundle: everything the bot knows
      index.md            rebuilt by the host
      <topic>.md          a note or a playbook: frontmatter + Markdown
      browser/<domain>/…          what it learned about a site
      computer/<platform>/<app>/… what it learned about an app
      projects/<repository>/…     what it learned about a repository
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

### Memory travels with the bot

SuperOne already keeps experience notes per site, per app and per project, in
stores that belong to the machine. That suits sessions. A bot is meant to
outlive a machine, so what a bot learns is kept with the bot.

- **One place.** In a bot session the existing experience tools
  (`browser_memory_*`, `computer_memory_*`, `device_memory_*`) and the
  summaries that entry tools attach read and write the bot's own `memory/`
  folder, under `browser/`, `computer/` and `device/`. The store already takes
  its root as an argument; a bot session passes the bot's folder.
- **Borrow, do not depend.** A read that finds nothing in the bot's folder
  falls back to the machine's shared store, read-only. A bot benefits from
  what sessions learned there; what the bot learns stays with the bot.
- **Repositories by identity.** Project notes are keyed by the repository's
  normalized remote URL, not by its local path, so they still match after the
  bot moves. Today's project key hashes the path.
- **No tool needed to use it.** The notes are plain OKF Markdown and the
  index is in the prompt. Where SuperOne's memory tools are missing, the bot
  reads the same files with its file tools.
- **The index stays small.** Top-level notes are listed one per line. Each
  site, app and repository folder is one line with a count and has its own
  `index.md`.
- **Moving a bot.** `bot.json` mirrors the definition, so the folder alone
  recreates the bot: export is an archive of `BOT_HOME` without its
  checkouts, import creates the bot from it on another machine (through the
  same confirm card).

### A bot's own tools

SuperOne already scopes MCP servers, skills and mini-apps to a project, keyed
by the project directory. A bot's home is a project, so that scope is the
bot's own:

| | Lives in | Managed with |
|---|---|---|
| MCP servers | The harness's project config in `BOT_HOME` (`.mcp.json`, Codex `config.toml`, the dsh profile layer) | File tools, or the harness's own commands |
| Skills | `BOT_HOME/.claude/skills`, `BOT_HOME/.agents/skills` | File tools |
| Mini-apps | `BOT_HOME/.superone/apps` | The existing `miniapp_dev_*` tools |

- **On top of the user's.** A bot still sees the user-level servers, skills
  and apps every session sees, and can switch one off for itself with the
  project-scope toggles that exist today.
- **They follow the bot.** A work session's cwd is a checkout, not the home,
  so the host resolves these from `BOT_HOME` for every session of the bot and
  hands them to the harness. Where a harness cannot take them for a session
  whose cwd is elsewhere, that is an explicit unsupported state for it.
- **Reload without being asked.** When a turn ends the host compares the
  bot's tool files with what the session loaded. If they changed it reloads
  (`reloadMcpServers`, `reloadPlugins`, the mini-app reload; a harness that
  cannot hot-reload is restarted and the thread resumed), then sends the bot
  a short host turn saying what is now available or what failed to start, so
  it can carry on. No tool call is needed, and so none can be forgotten.
- **Changing harness.** The host copies the bot's MCP servers into the new
  harness's project config through the existing MCP facade; skills already
  sit in both skill roots.
- No new gate: whatever trust prompt a project-scope server or mini-app gets
  today, it gets here.

### Self-learning

After work, a bot reviews what happened and saves what will help next time.

- **What it saves.** Facts about its job and environment as notes; a
  procedure that worked, and the pitfalls the user corrected, as playbooks;
  a stable preference of the user's as a directive in `USER.md`. Playbooks
  are notes in the same folder, found through the same index. There is no
  separate skills system, so what a bot learns works on any harness.
- **When.** In the Home Thread after every ten user turns, once the thread
  is idle; before `/new` rotates it; at the end of every background run. A
  per-bot switch turns it off.
- **How.** The host starts a review with a fixed prompt. Where the harness
  can fork a transcript, the review runs in a fork: the thread's context and
  transcript are untouched and the cached prompt is reused. Elsewhere it is a
  hidden host turn in the thread. The review uses file tools on the bot's
  home and nothing else.
- **Rules in the prompt.** Save only what the work actually showed. Update an
  existing note before adding one. Record the user's corrections. Never save
  a secret, an unresolved failure, or a claim that a tool does not work. Mark
  an outdated note deprecated instead of deleting it; deprecated notes leave
  the index.
- **What the user sees.** One compact row in the Home Thread naming the notes
  that changed.

## 4. Agent tools

All bot-only. `agent_profile_list`, `agent_profile_apply` and
`agent_profile_delete` are removed.

| Tool | Does | Who |
|---|---|---|
| `bot_list` | Lists bots with their state | Main bot |
| `bot_apply` | Creates or changes a bot, including its initial soul. Confirm card with the full definition or a field diff | Main bot |
| `bot_delete` | Deletes a bot. Confirm card | Main bot |
| `notify_user` | Reaches the user when the bot cannot continue without them (§7) | Every bot |
| `room_send` | Posts a message to a room the bot belongs to, from any of its sessions (§6) | Every bot |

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
- **Permissions.** A bot should rarely have to ask. Its default mode is the
  most permissive one its harness offers short of `bypassPermissions`: `auto`
  where the harness has it, so routine work proceeds and only what the
  harness judges risky is raised. The mode is shown on the confirm card and
  can be changed there; `bypassPermissions` on this machine is allowed and
  shown as a warning. The harness's existing sandbox toggle remains available
  as a bot setting; nothing new is built for it.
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
- **Routines.** An automation that belongs to a bot. A routine may set its
  own model and effort in the run configuration automations already have. It runs either in a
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
  minutes after waking, and turn limits and stall detection count awake
  time only. A run cut short by sleep is retried, not reported as a failure.

### Work sessions

A bot hands work to sessions it starts with the existing collaboration tools
(`session_collab_*`) and manages them as a parent session does: it briefs
them, messages them, reads their results, and closes them.

- **The bot is the parent, not one of its threads.** A work session belongs
  to the bot, so it survives a `/new` of the Home Thread and can be reached
  from any of the bot's sessions. Mail for the parent goes to the bot's
  current Home Thread. Today a child is tied to its parent's session id and
  is removed with it.
- **It runs in the bot's environment, always.** On the bot's computer, with
  its cwd in `BOT_HOME` or a bot checkout under `BOT_HOME/projects`, with the
  bot's own tools, and a permission mode no higher than the bot's. A launch
  that names the user's checkout, another machine or a repository not on the
  bot's list is refused. Inside the environment a launch needs no
  confirmation: the bot's confirm card is the standing consent.
- **Free per launch:** the agent (any harness), model and effort, as for any
  collaboration launch. Unset, they are the bot's.
- **A worker, not the bot.** A work session is an ordinary session doing a
  task for the bot. It does not get the soul or write the bot's memory; the
  bot learns from what comes back.
- **What the user sees.** The session's opening bubble reads "Task from"
  followed by the bot's chip (avatar and name) where a session chip is shown
  today, and its system prompt names the bot as its parent. Work sessions
  nest under the bot's row in the sidebar.
- **Housekeeping is the bot's.** It may settle and remove its own finished
  work sessions and their checkouts without asking.

### Group chat

A room is a conversation between the user and several bots.

**Why not the collaboration mailbox.** The mailbox is a private channel
between two sessions that share a grant: every message has one sender and one
recipient, each delivery wakes the recipient, and both ends are session ids.
A room needs one ordered log that every member reads, the user as a
participant, members that are bots (whose sessions rotate), and a rule for
who speaks next, since waking every member on every message would never
settle. So rooms get their own store; only the "deliver when idle" machinery
is shared.

- **Store.** A room, its members (bots), and one ordered message log whose
  senders are the user or a bot. Each member has a read cursor.
- **One room session per member.** A bot takes part in a room through a
  session of its own for that room, with its soul, memory index and tools.
  The room does not spill into its Home Thread.
- **A turn is a reply.** When a bot is given the floor, the host delivers the
  messages it has not seen, each labelled with its sender, and the bot's
  reply is posted to the room. No tool is needed to answer.
- **Who gets the floor.**
  - A message that `@`-mentions bots gives each of them a turn.
  - A message from the user that mentions nobody gives every member one turn.
  - A message from a bot that mentions nobody gives nobody a turn.
  - After the user speaks, bots may take at most a fixed number of turns
    between them before the room waits for the user again, so two bots cannot
    talk in circles.
- **Trust.** The user's messages are the user's. Another bot's message is a
  request from a colleague: it can ask, it cannot authorize. Each bot acts
  inside its own environment and permissions, whoever asked.
- **Speaking first.** `room_send` lets a bot post into a room from its Home
  Thread or a routine, for example to report something to the team. A room of
  two bots is a direct line between them.
- **Rooms in the UI.** Listed with the bots in the sidebar, with an unread
  count. The user creates a room and picks its members.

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

**Approvals.** Today a session is attended (prompts wait) or unattended
(prompts are denied at once, which is how automations run). A bot session is
always attended, even when nobody is there:

- The prompt parks the run in the existing permission waiter and goes out
  through the same channels as `notify_user`. The bot's row shows "waiting
  for you".
- **It never expires.** The host does not deny on the user's behalf.
- While it waits, that routine does not start again and the Home Thread's
  heartbeat is skipped, so nothing piles up behind it.
- Restarting the app or the machine ends a waiting turn as it does for any
  session; a routine then runs again at its next slot and asks again if it
  still needs to.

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
| `sessions.bot_id`, `sessions.bot_role`, `sessions.bot_room_id` | A bot-owned session, listed under the bot instead of a project. `bot_role` is `home`, `run`, `work` or `room` |
| `session_collaboration_grants.parent_bot_id` | A work session's parent is a bot, not a session |
| `bot_rooms`, `bot_room_members`, `bot_room_messages`, `bot_room_cursors` | Group chat |
| `automations.bot_id`, `automations.run_target` | Routines |

All additive.

## 10. Open questions

1. **Which channels first** after the desktop banner: phone push or an IM?
2. **`sbx` as the preferred sandbox backend.** It is a third-party CLI with
   experimental parts and no documented GUI. Decide after a spike.
3. **Default-harness launch pre-approval** sits behind the Agent Profile flag
   today. Proposed: keep it under a setting of its own name.
4. **Review cost.** Every ten turns and every background run is Hermes's
   cadence. A run that did little could skip its review; what is the
   threshold?
5. **Promoting what a bot learned.** A bot's site and app notes stay in its
   folder. Should the user be able to copy a good one into the machine's
   shared store for sessions to use?
6. **Rooms created by the main bot.** Should the main bot be able to open a
   room and pick its members, behind a confirm card, or is that the user's
   job only?
7. **Room turn limit.** Hermes allows three rounds per message and four
   hops between bots. What is the right ceiling here?
8. **Tools in work sessions, per harness.** Claude takes extra MCP servers
   as a launch option today. Which other harnesses can be handed a bot's
   servers and skills when the cwd is a checkout is settled by a spike.
9. **Bot files on a remote host.** They live where the bot runs, so the node,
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
  deadline, as §7 does. OpenClaw and Hermes forward it to chat, expire it and
  deny.
- **Quiet.** Every product that delivers scheduled output to a chat needs a
  "stay quiet" token (`NO_REPLY`, `[SILENT]`, `HEARTBEAT_OK`) that depends on
  the model remembering it. Delivering nothing and counting unread avoids
  the token. OpenClaw ships its heartbeat switched off and runs it only when
  the agent is idle.
- **Learning.** Hermes forks the agent in the background every ten turns to
  write memory and skills without touching the main prompt cache; OpenClaw
  runs a silent "write memory now" turn before compaction. §3 takes the
  fork and writes to the bot's own notes.
- **Group chat.** Orca has bot groups with threads, OpenBot has channels with
  a lane per channel so they stay out of the main chat, and Hermes has rooms
  of two to six bots capped at three rounds per message. All three keep a
  room in its own thread per member and bound the back-and-forth.
- **Results.** Orca and OpenBot hand a routine's result to the bot's next
  turn instead of waking it. Orca's full-wake check is the one adopted in §6.
- **A stored pointer to the permanent chat is fragile.** Hermes records five
  regressions from one and now identifies the chat by a property of the
  session, as §6 does.
