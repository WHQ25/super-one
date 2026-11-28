# SuperBot

Status: draft · Updated: 2026-11-28
Plan: [superbot.md](../plans/superbot.md) (drafted alongside; execution starts once this is accepted)

Scope: a **Bot** is a persistent digital worker: an agent with a role, a
memory, a computer of its own and the means to act without being asked. It
has a home workspace and one pinned Home Thread, keeps continuity in files,
runs scheduled work, stays silent unless something matters, and collects
approvals asynchronously.

A Bot is a first-class entity. It **replaces saved Agent Profiles**
([agent-profile.md](agent-profile.md)) as the one named agent in SuperOne
(§4).

## 1. Positioning

A Bot is a worker, not a companion. Its name, role and avatar exist so the
user can tell bots apart. There is no persona roleplay, mood or avatar
animation.

| | Session (today) | Bot |
|---|---|---|
| Bound to | One project | No user project. Its own home on its own computer |
| Lifetime | One task | Open-ended. One Home Thread, rotated by hand |
| Continuity | The transcript | `USER.md` / `MEMORY.md`, re-injected on every launch |
| Starts work | The user sends a message | The user, a schedule, a heartbeat, or another session delegating |
| Default output | Every turn is shown and may ring | Silent. Speaks through `notify_user` |
| Approvals | The user is present | The user is elsewhere: prompts wait, notify, and expire |
| Where it writes | The user's checkout or `~/.worktrees` | Its home and bot-owned checkouts of allowlisted repositories |
| Sidebar | Under its project | **Bots** group, one row per bot |

The workspace and memory are mostly prompt engineering and small host tools.
The hard part, and the part this proposal spends most of its length on, is
**isolation**: a bot is only useful unattended if it rarely has to ask, and it
can only be allowed to ask rarely if what it can damage is small.

Non-goals: companionship; team or multi-user bots; a marketplace or templates;
a task board; external chat channels and webhooks in the first release (§12).

### Principles

1. **One named agent.** A Bot is the only user-defined agent. No second
   profile or persona system sits beside it.
2. **A bot has a computer.** Where a bot runs, what it can reach and how much
   it may do without asking are one decision, made when the bot is created and
   shown in plain language.
3. **Fewer prompts come from a smaller blast radius, not from skipping
   checks.** A bot never runs `bypassPermissions` on the user's primary host.
4. **Leaving the boundary is a structured request.** A bot asks to publish a
   branch or reach a new domain. It is never offered "run this command
   unsandboxed".
5. **The host owns what the model must not forge**: the bot's definition,
   memory files, schedule, notifications and state.
6. **Silence is structural.** Interrupting the user is a tool call the host
   can validate and rate-limit, not a text convention.
7. **Shared contracts, no harness branches.** What a harness can enforce is
   capability data; anything it cannot is an explicit unsupported state.

## 2. What existing bots do

Read from source: Orca (`stablyai/orca`), OpenBot (`nightly-labs/openbot`) and
CopilotKit OpenBot (`CopilotKit/OpenBot`; its server, policy engine and
computer image are closed, so that column rests on its docs, API spec and
client code).

| | Orca | nightly-labs OpenBot | CopilotKit OpenBot |
|---|---|---|---|
| Named agent | Bot only | Agent only | Bot only (`agent_profiles` is the bot's own card) |
| Home | `~/.orca/bots/<slug>`, session cwd | `~/OpenBot/Agents/<id>`, session cwd | `/workspace` volume in its computer |
| Instructions | `SOUL.md` owned by user and bot, plus a generated `AGENTS.md`, plus a system-prompt preamble | `AGENTS.md` in the workspace; the bot edits it, with a diff row and undo | Field on the bot |
| Memory | Bot edits `MEMORY.md` with file tools; host diffs each turn, restores lost lines, tags provenance; 90-day history outside the home; nightly tool-free tidy-up | `remember` tool into database rows; 8,192-byte injected budget; later changes sent as diffs; writes commit only if the turn completes | Tools; bot-formed memories are not recalled until the person accepts them |
| Where it works | The user's files "as you". Coding is delegated to workers in child worktrees | User folders in place (up to 32 writable roots). No worktrees | A container: shell, headed Chromium on Xvfb, screen streamed to the client, human take-over |
| Default permissions | `full-access` | Full access with auto-approve | Governed tools only; harness built-ins stripped |
| Sandbox | None by default. Read-only patrol mode enforced by hooks | Optional "workspace only": Claude SDK sandbox, Codex `workspace-write`, Seatbelt wrap for other CLIs (macOS only) | Container, optional gVisor; egress filter proxy; per-computer derived tokens |
| Unattended approval | Waits in a "Needs you" panel or the thread that asked. No timeout | Held, run marked needs-attention, answerable from phone or chat button. No timeout | Asynchronous, server resumes the turn. Rules: `allow`, `pre_approved`, `ask`, `hand_off`. No expiry seen |
| Staying quiet | Final message exactly `NO_REPLY` | `routine_no_update` tool or `[SILENT]`; docs note small models forget it | Check-in sends nothing unless needed; one batch per hour, 24 per day |
| Routine result | A silent note read with the owner's next message, or a message that wakes the bot | Digest appended to the chat's next handoff (1,500 chars per run, 6,000 total) | Message in the bot's conversation |
| Sleep | Awake-time clock; `pmset -g systemstate` to reject Dark Wake; settle after wake; a run cut by sleep is retried | Suspend and resume from `powerMonitor`; missed policy `skip` or `run-once` | Server-side; missed windows skipped |
| Credentials | Loopback MCP relay with a per-bot token | Shares the user's CLI logins | Model gateway with per-run tokens; vault never shown to bots |

What this settles:

- **All three have one named agent.** None keeps a reusable profile beside it.
- **None isolates a local bot by default.** Two run with full access in the
  user's files; the third moves everything into a container. A bot that works
  on the user's repositories from its own checkout, inside a sandbox, with a
  repository allowlist, is the gap.
- **Nobody auto-denies, and nobody expires.** All three park the request and
  reach the user. Parking without a deadline blocks the lane indefinitely,
  which is the reason for the TTL in §9.3.
- **"Stay quiet" tokens are unreliable.** The opposite polarity, where silence
  needs no action from the model, avoids the failure the OpenBot docs report.
- **A result does not have to wake the bot.** Orca's silent note and OpenBot's
  digest are the same idea as §7.4.
- **The Claude SDK sandbox accepts write roots and write denials**
  (`filesystem.allowWrite` / `denyWrite`), and other CLIs can be confined by
  wrapping the process. Both are in production in OpenBot.

## 3. Today

| Layer | Where | State |
|---|---|---|
| Saved Agent Profile | `config.profile` on a `session_providers` row; `packages/shared/src/agent-profile.ts`; `agent_profile_*` tools; `AgentProfilesPage.tsx`; `agent_profile_approvals` | Experimental, off by default. Identity, instructions, runtime. Replaced by Bot (§4) |
| Collaboration agent | `SessionAgentProfile` (`packages/shared/src/agent-types.ts`), derived per provider row in `apps/desktop/src/main/session/agent-profiles.ts` and `apps/cli/src/session/collaboration-profiles.ts` | The launch-target contract behind `@` mentions and `session_collab_*`. Stays |
| Launch defaults | `resolveAgentLaunchDefaults`, `validateAgentProfileRuntime`, `agent-profile-options.ts` | Harness-neutral resolver and option catalog. Reused by Bot |
| Prompt composition | `SessionManager` create and resume compose `systemPromptAppend` (`session-manager.ts`) | Re-read on every create and resume. CLI turn runners do not read `systemPromptAppend` yet |
| Automations | `apps/desktop/src/main/automation-service.ts`, `db-automations.ts`; node twin in `packages/runtime/src/automations/` | Project-scoped, a fresh session on the harness base row, 30 s wall-clock poll, no sleep awareness. Startup recomputes every `next_run_at`, dropping runs missed while closed |
| Unattended runs | `SessionCreateOptions.unattended` → Claude `permissionPrompts: 'none'`; `runAutomationSession` defaults Claude and ACP to `bypassPermissions` | A prompt is denied at once. There is no "ask later" |
| Notifications | `packages/shared/src/notifications.ts`, `apps/desktop/src/main/notifications/` | Six kinds with fixed bodies, one channel (desktop), suppressed while the app is focused or a phone is connected. No mobile push channel |
| Worktrees | `packages/runtime/src/git/worktree-plan.ts`, `worktree-ops.ts` | Root fixed at `~/.worktrees/<repo>` |
| Sandbox | `packages/shared/src/harness/harness-sandbox.ts`, `packages/runtime/src/sandbox/probe.ts`, `packages/codex/src/sandbox-policy.ts` | Claude is passed `{ enabled, autoAllowBashIfSandboxed, failIfUnavailable: false }` only: no write roots, and it runs unsandboxed when the sandbox is unavailable. Codex already takes writable roots |
| Nodes | `apps/cli`, `apps/cli/docker/` | The Docker lab is a development environment (source mount, password login). `computer_*` has a macOS adapter only; remote host actions execute on the controlling desktop |
| Sleep | `apps/desktop/src/main/power-management-service.ts`, `powerMonitor.on('resume')` | Keep-awake policy and reconnect. No awake clock |

## 4. Bot replaces Agent Profile

"Profile" names three things in the code. Only one goes away.

| Piece | Decision |
|---|---|
| **Saved Agent Profile**: the `config.profile` spec and parser, the store's `profiles` writer, `agent_profile_list` / `apply` / `delete`, the confirm card, the Settings page, saved-profile approval fingerprints, `experimentalAgentProfilesEnabled`, the `agent-profiles` manual | **Removed.** A bot covers identity, instructions and runtime, and adds what made a profile feel thin: a place to work, memory, a schedule and a way to reach the user |
| **Collaboration agent contract**: `SessionAgentProfile`, base-row derivation, mention targets, and the pre-approval of launches at a harness's current defaults | **Kept.** It describes "the Claude harness with my settings" and is how `@claude` works. Bots are added to it as launch targets (§10). Renaming the type is not part of this work |
| **Launch-defaults machinery**: the resolver, runtime validation, harness option catalog, the launch controls in the confirm card | **Kept and reused**, moved out of `agent-profile*` modules into neutral ones so nothing a bot imports is named for a removed feature |

Consequences:

- `session_providers` returns to what it was before profiles: one base row per
  harness, holding connection settings. A bot is not a provider row. A bot
  session runs on its harness's base row and carries `sessions.bot_id`.
- A bot's harness is a field, not its identity. Changing it rotates the Home
  Thread (sessions are harness-bound); memory, home, routines and checkouts
  carry over.
- Existing saved profiles are converted once into bots with the same name,
  description, instructions and runtime, on the host computer with no
  repositories. Their sessions move to the harness base row, as profile
  deletion already does. The feature was experimental, so a downgrade after
  conversion loses saved profiles; the `agent_profile_approvals` table stays
  in place, unused, under the additive-migration rule.
- The "specialist I `@`-mention" use case moves to bots, with one change in
  meaning: a delegated bot works in **its own** checkout, never in the
  requester's (§10).

## 5. Data model

### 5.1 Definition

```ts
// packages/shared/src/bot.ts
export interface BotSpec {
  version: 1
  identity: {
    name: string
    /** What this bot is for. Shown to the user and to agents choosing a delegate. */
    description: string
    avatar?: { emoji: string; color?: string }
  }
  /** The role. Appended to the harness system prompt on every launch. */
  instructions?: string
  runtime: {
    harnessId: HarnessId
    /** ACP harnesses: the protocol agent. */
    acpAgentId?: string
    /** Credential reference, never a raw key. Absent = the user's default. */
    apiProviderId?: string | null
    model?: string
    effort?: string
    options?: AgentProfileOptions
    permissionMode?: PermissionMode
  }
  /** Where the bot runs and what it may reach (§6). */
  computer:
    | { kind: 'host' }
    | { kind: 'sandbox'; environmentId: string }
    | { kind: 'remote'; environmentId: string }
  /** Canonical repository paths on that computer. The allowlist. */
  projects?: string[]
  memory?: { enabled: boolean; injectBudgetChars?: number }
}
```

Rules:

- **Every write is user-confirmed.** `bot_apply` raises a confirm card showing
  the full definition on create and a field diff on update; there is no
  auto-accept path. Because the stored definition is always the confirmed one,
  no separate approval fingerprint is needed.
- **Widening is highlighted**: a new repository, a different computer, a
  higher permission mode. A bot can be narrowed without ceremony.
- On `computer.kind: 'host'`, `permissionMode: 'bypassPermissions'` is
  rejected by name.
- `runtime` is validated against the harness catalog with the existing
  resolver. Launch values resolve as: launch > bot > the user's global
  preference > catalog default. A background run never inherits the model the
  user last picked in a composer.
- Instructions stay in the definition, not in a file the bot can write. Orca
  and OpenBot let a bot edit its own instructions; with writes auto-allowed
  inside the bot's home, that would let one injected turn rewrite the role for
  every later one. A bot proposes a change through `bot_apply`, and the user
  sees the diff.

### 5.2 State

State that changes without consent lives beside the definition, not in it.

| Table / column | Purpose |
|---|---|
| `bots (id PK, slug UNIQUE, name, spec_json, home_project_id, home_session_id, paused_at, notify_level, created_at, updated_at)` | One row per bot. `slug` names `@` mentions and the `bot/<slug>/` branch namespace. `notify_level` is the user's `all`, `needs_input` or `none` |
| `bot_digests (id PK, bot_id, automation_id, run_session_id, status, summary, created_at, delivered_at)` | Routine results waiting for the Home Thread's next turn (§7.4) |
| `projects.owner_bot_id` | Marks the bot's home as a project row no project list shows (`sessions.project_id` and `automations.project_id` are `NOT NULL`) |
| `sessions.bot_id` | A bot-owned session: hidden from project lists, shown under the bot |
| `automations.bot_id`, `automations.run_target` | Routines (§7.2) |

All additive. Every bot turn also records its **initiator** (`owner`,
`routine`, `heartbeat`, `delegation`) in the message metadata, so an approval
card can say what started the work and policy can treat an unattended turn
differently from one the user typed.

### 5.3 Capabilities

```ts
// HarnessCapabilities
bot: {
  /** How writes can be confined to given roots. */
  scopedSandbox: 'native' | 'wrapped' | 'none'
  /** A parked prompt survives for hours without failing the turn. */
  deferredPermissions: boolean
}
```

## 6. The bot's computer

A bot is assigned a computer when it is created. The choice fixes three
things together: where the bot runs, what it can reach, and how much it may do
without asking.

| | This machine (tier 1) | Local sandbox (tier 2) | Remote host (tier 3) |
|---|---|---|---|
| `computer.kind` | `host` | `sandbox` | `remote` |
| Runs in | An OS sandbox on the user's machine | A managed microVM or container on the user's machine | A paired CLI node: Mac mini, VM, server |
| Can write | Its `work/` folder and its active checkout | Its mounted `work/` and `projects/` | That host's bot home |
| Host files and credentials | Present; reads of credential stores denied | Absent | Absent |
| Highest permission mode | `acceptEdits`, with sandbox auto-allow | `bypassPermissions` | `bypassPermissions` |
| GUI of its own | No (`computer_*` would take the user's pointer) | Optional virtual display | The machine's own |
| Always on | While the desktop is awake | While the desktop is awake | Yes, once the bot lives on the node (§6.8) |
| Release | First | Later phase | Later phase |

### 6.1 Home

```
$SUPERONE_HOME/bots/<botId>/        BOT_HOME
  USER.md               who the user is, how they want to be worked for
  MEMORY.md             what the bot has learned about its job
  memory/.history/      one backup per write, for undo
  work/                 Home Thread cwd; scratch and artifacts
  projects/<project>/<checkout>/    bot-owned checkouts
```

- `BOT_HOME` comes from `resolveSuperoneHome()`, so it follows the build
  variant and `SUPERONE_HOME`.
- The bot's write roots are `work/` and its active checkout. Memory files and
  their history sit beside those roots, not under them, so the sandbox keeps
  the bot out of them without a special rule. Memory changes go through
  `agent_memory` (§8).
- No `CLAUDE.md` or `AGENTS.md` is ever written under `BOT_HOME`. Harnesses
  load those from `cwd` and its parents, which would inject text a second
  time, outside the budget. Orca ships both a generated `AGENTS.md` and a
  system-prompt preamble and has to keep the two in step; one channel avoids
  that.
- `<project>` is `<slug>-<hash8>` of the canonical repository path, the scheme
  `deriveProjectMemoryKey` already uses.
- The home's `projects` row carries `owner_bot_id` and is filtered from every
  project list, picker and mention source.
- Deleting a bot moves `BOT_HOME` to `bots/.trash/` and purges it later.

### 6.2 This machine

**Allowlist.** The user authorizes repositories in the confirm card. A bot
session whose target is not in `projects` is refused by the host before it
starts.

**Bot checkout.** Project work never runs in the user's main checkout or in
`~/.worktrees`. The host cuts a worktree at
`BOT_HOME/projects/<project>/<epoch>-<shortHash>` on a branch
`bot/<slug>/<topic>`. `planNewWorktreePaths` gains a root input and
`activateWorktree` passes it through; the repo lock, `.superone/worktree.json`
sparse and shared paths and rollback are reused. Bot checkouts are listed
under the bot; the `~/.worktrees` sweep in Storage does not own them.

**Sandbox.** The session starts confined, by one of two routes recorded in
`bot.scopedSandbox`:

- `native`: the harness's own sandbox given explicit roots. Claude takes
  `sandbox.filesystem.allowWrite` / `denyWrite`; Codex and dsh take writable
  roots in the workspace-write policy.
- `wrapped`: for a harness with no sandbox of its own (OpenCode, most ACP
  agents), the host launches the harness process inside an OS sandbox.
  Anthropic's `sandbox-runtime` does this on macOS (Seatbelt) and Linux
  (bubblewrap) for any command, and already refuses writes to `.git/hooks`,
  `.git/config`, shell rc files and a worktree's `.git` pointer.

Both routes get the same neutral policy from the host:

- write roots: `BOT_HOME/work`, the active checkout, the git paths below;
- read denials: `~/.ssh`, `~/.aws`, `~/.config/gh`, `~/.gnupg`, `~/.netrc`,
  cloud CLI config, browser profiles, the SuperOne database and credential
  store, Keychain access;
- network: an allowlist of domains (model endpoint, package registries, read
  access to the forge).

Two settings differ from how SuperOne starts a sandboxed Claude session today,
and both matter:

- **Fail closed.** If the sandbox cannot start, the bot session does not
  start. Today's `failIfUnavailable: false` would silently run a bot
  unconfined.
- **No unsandboxed retry.** `allowUnsandboxedCommands` is off. See §6.5.

Inside the boundary, file edits and local commands auto-allow. A harness with
`scopedSandbox: 'none'` can still be a bot on this machine, with no
auto-allow: every write prompts, and the confirm card says so.

**The shared `.git`.** A linked worktree's index and `HEAD` live in
`<main>/.git/worktrees/<id>/`, and commits write objects and refs into the
main repository's common directory. That directory is outside `BOT_HOME` and
also holds `hooks/` and `config`, which run code on the user's next git
command. The write roots therefore name exact paths:

| Path under `<main>/.git` | Bot access | Why |
|---|---|---|
| `worktrees/<id>/` except `config.worktree` | write | this checkout's index, `HEAD`, logs |
| `objects/` | write | new commits; content-addressed |
| `refs/heads/bot/<slug>/`, `logs/refs/heads/bot/<slug>/` | write | the bot's own branches |
| `hooks/`, `config`, `info/`, `worktrees/<id>/config.worktree` | **never** | code execution outside the sandbox |
| other `refs/`, `packed-refs`, other worktrees' admin dirs | never | the user's branches and checkouts |

The host creates the checkout, sets `gc.auto=0` for it and finishes sparse
setup before the sandbox starts. The residual risk is stated plainly: write
access to `objects/` permits deleting loose objects, so a hostile process
could damage the user's repository (recoverable from the remote, not silently
exploitable). Host git calls against a bot checkout must not trust files the
bot can write.

The stricter alternative is an **isolated clone** (`git clone --local`,
`origin` re-pointed upstream): its `.git` is wholly inside `BOT_HOME`, the
policy is one root, and nothing the bot does reaches the user's repository.
It costs immediate visibility of bot branches and the `sharedPaths` links.
This machine starts with worktrees; the sandbox computer uses clones. Whether
this machine should switch is open (§13.1).

**Host tools are outside the sandbox.** `terminal_*`, `computer_*`,
`browser_*` and `config_apply` run in the host process on the user's real
machine. In a bot session they keep their confirmations and are never
auto-allowed.

### 6.3 Local sandbox

A managed sandbox is an environment like any node: it runs `@superone/cli`,
pairs with the desktop and is addressed by `environmentId`. Two backends sit
behind one environment kind:

| | Docker Sandboxes (`sbx`) | Plain container |
|---|---|---|
| Boundary | A microVM per sandbox: own kernel, own Docker engine | Shared kernel; namespaces |
| Needs | macOS 14+ on Apple silicon, Windows 11, or Ubuntu 24.04+ with KVM. No Docker Desktop | Docker, OrbStack or Podman |
| Credentials | A host-side proxy injects auth headers; the sandbox holds a placeholder | SuperOne's own relay (§6.6) |
| Network | Host proxy with presets (`allow-all`, `balanced`, `deny-all`) and per-sandbox rules | SuperOne-managed egress proxy |
| Use | Preferred where it runs | Fallback: Intel Macs, hosts without KVM |

Common to both:

- **Mounts**: `BOT_HOME/work` and `BOT_HOME/projects`, nothing else. Memory is
  not mounted; `agent_memory` is a host action.
- **Repositories are isolated clones.** A linked worktree cannot be mounted
  alone (its `.git` pointer names a host path), and mounting the user's `.git`
  would hand over exactly the paths §6.2 withholds.
- **No host home, no SSH agent, no Docker socket.** `sbx` forwards the SSH
  agent by default; that is turned off. Only SuperOne's environment manager
  talks to the container runtime, through four verbs: ensure, stop, reset,
  list.
- **Egress is closed until a policy is applied**, and cloud metadata addresses
  are always refused.
- **Autonomy**: with host files and credentials absent and the sandbox
  disposable, the user may allow `bypassPermissions` inside it. Publishing
  still goes through §6.5, since the credential is not there.
- The image is built from the published CLI package, not from the lab in
  `apps/cli/docker/`.

**GUI variant.** An image with `Xvfb`, a light window manager (Openbox or
XFCE), `tigervnc` and `noVNC` gives the bot its own display, so `computer_*`
and `browser_*` never take the user's pointer, keyboard or browser. The noVNC
view embeds in the desktop for human take-over (login, CAPTCHA); bot actions
pause while a human has control. This needs a Linux adapter beside
`computer-use/platform/macos-adapter.ts`, a node-local browser backend, and
those host actions routed to the node instead of the controlling desktop.
`sbx` documents no desktop support; the variant is verified on a custom image
before it is promised.

### 6.4 Remote host

The bot is bound to a paired CLI node. The machine is the boundary, so this
kind carries the highest autonomy and is the only one that is always on.
`projects` are paths on that host, which keeps its own clones.

### 6.5 Leaving the boundary

Whatever the computer, some actions reach outside it. They are structured
requests with their own approval cards, not shell commands the user is asked
to wave through:

| Request | What the card shows | Executed by |
|---|---|---|
| Publish: push a `bot/<slug>/…` branch, open a pull request | repository, branch, commit list, destination | The host, with the user's credentials |
| Reach a new domain | the domain and the command that asked | The sandbox policy, updated |
| Work in another repository | the path | `bot_apply` (a definition change) |

`git push` from inside the sandbox fails by construction: the credentials are
read-denied or absent. The alternative, letting a blocked command be retried
outside the sandbox after one approval, turns a tap on a phone at 2 a.m. into
full host access for that command. That is why the retry is switched off.

### 6.6 Credentials

- **Model credentials.** API-key providers already sit behind a loopback proxy
  that holds the real key (`packages/runtime/src/llm-proxy/manager.ts`,
  desktop `providers/llm-proxy-manager.ts`). For a sandbox the relay is
  exposed to that environment only, with a per-environment token derived from
  a host secret instead of the shared placeholder. On `sbx` the built-in proxy
  does this. Subscription logins are per environment: the user signs in inside
  the sandbox once.
- **Git and forge credentials** never enter a sandbox. Publishing is §6.5.
- **MCP and other tool tokens** (later phase): a `127.0.0.1` relay with a
  per-bot token for each app run. The harness is given the relay URL and that
  token; the relay strips whatever authorization the agent sends, injects the
  saved one, follows no redirects, and refuses requests that carry an `Origin`
  or a foreign `Host`.

### 6.7 Permission resolution and tool surface

| Computer | Sandbox | Session starts with | Still asks |
|---|---|---|---|
| host | native or wrapped | bot mode capped at `acceptEdits`; auto-allow inside the roots | §6.5 requests, host tools |
| host | none | bot mode capped at `acceptEdits` (`default` where edits cannot be accepted) | every write and command the mode does not cover |
| sandbox | any | bot mode, up to `bypassPermissions` | §6.5 requests, host tools aimed at the desktop |
| remote | any | bot mode, up to `bypassPermissions` | host tools aimed at the desktop |

The cap is applied after the launch resolver, so a stored or inherited mode
never exceeds the computer.

| Tool | Home Thread | Isolated run |
|---|---|---|
| `agent_memory` read, add | yes | yes |
| `agent_memory` replace, remove | yes | no |
| `notify_user` | yes | yes |
| `automation_apply` for its own routines (existing confirm) | yes | no |
| `bot_apply` on itself (confirm) | yes | no |
| Publish and domain requests (§6.5) | yes | yes |

Isolated runs read untrusted material: web pages, mail, issue text. They
cannot rewrite memory, change the schedule or raise a card that widens the
bot. A bot can never widen itself or another bot without the card.

### 6.8 Control plane and execution plane

The **control plane** (definition, state, memory files, scheduler,
notifications) runs on the host that owns the bot: the desktop at first. The
**execution plane** (harness process, `work/`, checkouts) runs on the bot's
computer. For sandbox and remote computers the desktop creates sessions over
the existing node RPC, and `agent_memory` and `notify_user` come back as host
actions.

One implementation of memory and scheduling is the gain. The cost is that a
remote bot acts only while the desktop is awake. Making a bot
**node-resident**, with the control plane on the node, is the later step that
makes a remote computer always-on. Sandbox and remote computers also need CLI
turn runners to read `systemPromptAppend`, which they do not today.

## 7. Threads and scheduling

### 7.1 Home Thread

- One per bot (`bots.home_session_id`), `cwd = BOT_HOME/work`.
- The **Bots** sidebar group, on desktop and mobile, shows one row per bot:
  avatar, name and one state (working, waiting for approval, unread, paused).
- `/new` rotates it. The old thread stays readable in the bot's history;
  unsent queued messages move to the new one. A change of harness rotates it
  too.
- On every create and resume the host recomputes the append: identity and
  role, the bot protocol (silence, memory and notification rules), then the
  memory snapshot.
- Bot-owned sessions are excluded from project lists, settled lists and
  project mention sources.

### 7.2 Routines

A routine is an automation that belongs to a bot. `automations` gains
`bot_id` and `run_target: 'isolated' | 'home'`; `NULL` keeps today's behavior.

- `isolated`: a fresh bot session per run, in `BOT_HOME/work` or, when the
  routine names an allowlisted repository, in a bot checkout.
- `home`: the prompt is sent into the Home Thread as a host-authored turn.
- Bot routines are never `unattended` (§9.3).
- A routine never overlaps itself: a run parked on an approval keeps its slot.
- Guardrails: a 15-minute minimum interval; a routine is switched off after
  ten consecutive failures, with one notice; a per-routine `missed` policy,
  `run-once` or `skip`.

### 7.3 Heartbeat

A heartbeat is a `home` routine with a checklist prompt. The host wraps it
with the time and pending digests.

**Busy rule: skip, do not queue.** If the Home Thread is streaming, has a
pending interaction or is in error when the heartbeat is due, it is recorded
as `skipped` and the next slot is computed. The predicate is the one
collaboration wakes use (`collaboration-wakes.ts` `canAdmit`). Orca queues
home-chat messages behind a running turn; for a periodic check that produces a
burst of stale heartbeats when a long turn ends.

Heartbeat turns are tagged as host-authored, so the transcript folds them and
`completed` notifications ignore them.

### 7.4 Results of isolated runs

When an isolated run ends, the host:

1. Appends a **Result Card** to the Home Thread: routine, outcome, duration, a
   link to the run. It is a host-authored row (the `providerId: 'system'`
   pattern of plugin notices): visible to the user, absent from the model's
   context.
2. Queues a **digest**: the run's final assistant message, cut to 1,500
   characters.

The next Home Thread turn, whoever starts it, carries the pending digests (at
most 6,000 characters; the rest collapse to a count) in a tagged block marked
as data. The Home Bot is **not** woken to read a result: a bot with twenty
routines would otherwise spend its day acknowledging itself. A routine may opt
into waking the bot when its result needs a reaction.

### 7.5 Awake time

macOS wakes briefly with the lid closed (Dark Wake). A poll that fires then
starts a run the machine suspends mid-turn, and wall-clock timeouts keep
running during sleep. A host **awake clock** handles both, following Orca's
working design:

- Elapsed time is a monotonic heartbeat; a gap over a minute is sleep and is
  not counted.
- On macOS a run starts only in a full wake: `pmset -g systemstate` must
  report the `Graphics` capability. An unreadable answer counts as not awake.
- After a wake, scheduled work waits two minutes for the network to settle.
- Deadlines for bot work count awake time: the approval TTL, turn limits,
  stall detection.
- A run cut short by sleep is retried, not reported as a failure.
- While a run is active the app holds the existing
  `prevent-app-suspension` blocker.

The guard does not override the user's sleep policy: with
`powerMode: 'prevent-idle-sleep'` or `'lid-closed-on-ac'` the machine is
awake, and routines run.

## 8. Memory

```ts
agent_memory({
  action: 'read' | 'add' | 'replace' | 'remove',
  target: 'user' | 'memory',
  content?: string,   // add, replace
  match?: string,     // replace, remove: unique substring of one entry
})
```

- **Host-owned**, registered only in bot sessions and resolved from
  `sessions.bot_id`, never from `cwd`: it works the same in the Home Thread,
  in a checkout and from a sandbox. No confirm card.
- `user` → `USER.md`; `memory` → `MEMORY.md`. Entries are delimited blocks.
  Each file has a hard cap and the caps sum to the budget (default 8,000
  characters), so the injected snapshot is always the whole memory. An `add`
  past the cap fails and asks the agent to consolidate. Nothing is truncated
  silently.
- **Frozen snapshot.** At create and resume the host injects both files in a
  block labelled as notes to consult, not instructions, which the current
  conversation outranks. A write during the session changes the file and is
  reported in the tool result, but does not rewrite the system prompt, so the
  provider's prompt cache survives a thread meant to live for weeks.
- **Guards, all deterministic:** secret-shaped text is redacted; hidden and
  bidirectional characters and forged SuperOne prompt tags are refused; a
  duplicate is a no-op; `replace` and `remove` must match exactly one entry;
  an entry written in a turn the owner did not start is tagged with its
  source. The same checks run at injection, since the files can be edited by
  hand.
- **Undo.** The previous file is copied to `memory/.history/` before each
  write. Settings shows a bot's memory, lets the user edit it and restores any
  version.

A tool is chosen over Orca's direct file edits because it needs no post-turn
diff to recover lost lines and works where the files are not mounted. There
is no model-driven tidy-up or review pass in the first release; the cap makes
the bot consolidate as it goes.

Separate from the existing interaction memory (`browser_memory_*` and
friends), which keeps per-target playbooks and stays available to bots.

## 9. Silence, notifications and approvals

### 9.1 Silent by default

- A bot turn the user did not start raises no `completed` notification.
- A heartbeat that neither notified nor changed anything folds into one
  compact row; consecutive quiet ones collapse into a count.
- There is no `[SILENT]` or `NO_REPLY` token.

### 9.2 `notify_user`

```ts
notify_user({ title?: string, body: string, urgency?: 'normal' | 'high' })
```

- Registered only in bot sessions. It becomes a `NotificationIntent` of a new
  kind, `'agent'`, with its own switch in `NotificationSettings`, and it obeys
  the bot's `notify_level`.
- The banner's title is the bot's name, set by the host. The agent's `title`
  is the first line of the body. Text is plain and length-capped.
- This is the one kind whose body is model-written; the others use a fixed
  status so request content never reaches an OS banner. That is why it has a
  separate switch.
- **Deep link**: the bot's Home Thread, where a matching row is appended.
- **Focus and phone**: an intent not shown as a banner marks the bot's row
  unread instead of being dropped.
- **Rate limit**, in the host: one pushed `normal` notification per bot per
  hour and 24 per day; `high` has a smaller daily allowance of its own. Over
  the limit, the row is recorded and the agent is told it was not pushed.

### 9.3 Attended-async approvals

Today a session is attended (prompts wait forever) or `unattended` (prompts
are denied at once). A bot needs a third behavior: **someone will answer,
later.**

- Bot sessions are never `unattended`. A prompt parks the run in the existing
  permission waiter; there is no second permission path.
- The existing `permission`, `confirm`, `question` and `plan` notifications
  fire and link to the session that asked. The card names the initiator. The
  bot's row shows "waiting for approval", and a Home Thread row links to the
  request.
- **24 h TTL, in awake time.** On expiry the host denies through the normal
  path with a message the model can act on, and raises a failure notice and a
  digest. The three products in §2 never expire a request; a parked run then
  holds its routine slot until someone notices.
- Host confirmations raised inside a tool, which settle through
  `HostConfirmRegistry`, follow the same rule.

There is no mobile push channel yet. A phone sees a pending approval only
while connected, through the existing permission sheet. A push channel behind
`NotificationChannel` is a dependency of "approve from anywhere" (§13.4).

## 10. Delegation

Bots join the collaboration agent list: `@reviewer` and
`session_collab_request` can name a bot.

- A delegated task starts an **isolated bot session** on the bot's computer,
  with its role and memory snapshot. The result returns to the requester over
  the existing collaboration channel and is recorded in the bot's activity.
- If the requester's repository is in the bot's allowlist, the bot works in
  its own checkout of it, optionally carrying the requester's uncommitted
  changes (`activateWorktree` already supports the carry). Otherwise it works
  in `BOT_HOME/work`. It never runs in the requester's checkout.
- A request inside the bot's declared scope needs no launch confirmation: the
  bot's confirm card is the standing consent. A request outside it is refused
  with the reason, not prompted.
- Plain `@claude` and `@codex` children are unchanged and still work in the
  requester's checkout.

## 11. Surfaces

- **Create and edit**: by asking any agent, which calls `bot_apply`. The card
  shows identity, role, runtime with the composer's launch controls, the
  computer with its plain-language consequence, the repository allowlist and
  the memory switch.
- **Sidebar**: the Bots group above projects, desktop and mobile.
- **Bot page** (Settings → Agent → Bots, where Agent Profiles was): routines,
  activity, memory with history, checkouts, notification level, pause, delete.
- **Chat**: Result Card, folded heartbeat row, notification row and memory
  row, as shared `packages/chat-view` presenters.
- Behind `experimentalBotsEnabled`.

## 12. Phases

1. **Bot core**: definition, `bots` table, `bot_*` tools and confirm card,
   home, Home Thread, desktop Bots group and page. Spikes run alongside.
2. **Retire Agent Profile**: convert saved profiles, remove the feature, keep
   the collaboration contract.
3. **Memory.**
4. **Routines**: heartbeat, results, awake clock.
5. **Silence and async approvals.**
6. **This machine**: allowlist, bot checkouts, scoped sandbox, publish
   request.
7. **Delegation.**
8. **Mobile parity.**
9. **Local sandbox**, then its GUI variant.
10. **Remote host**, then node-resident bots.
11. **Later**, each with its own proposal: MCP credential relay; external
    channels routed into per-channel side threads with their own trust level,
    never into the Home Thread; webhook triggers with exact-match JSON Pointer
    filters applied before a model sees the event; a rules layer over
    approvals (`allow`, `ask`, `hand_off` by action kind and initiator) with
    an audit log; a read-only patrol mode; templates and import.

Until phase 6 a bot works only in `BOT_HOME`.

## 13. Open questions

1. **Worktree or clone on this machine.** Worktrees reuse the shipped
   lifecycle and keep bot branches visible in the user's repository, but the
   sandbox must reach into the user's `.git` and leave `objects/` writable.
   Clones give a one-root boundary and make all three computers identical, at
   the cost of an explicit fetch-back. Proposed: ship worktrees if the spike
   shows the §6.2 path table holds on each sandbox route; otherwise clones.
2. **`sbx` as the preferred sandbox.** It brings the microVM, credential proxy
   and network policy for free, but it is a third-party CLI still marking
   kits and custom secrets experimental, and it documents no GUI. Proposed:
   decide after the spike; the plain container is built either way.
3. **Wrapped sandbox for harnesses without one.** It makes every harness a
   first-class bot on this machine, but the whole harness process then runs
   confined and needs its own config, its login and SuperOne's loopback MCP
   allowed. Proposed: spike it on one ACP agent before committing.
4. **Mobile push.** Async approval is weak without it. Is it scheduled with
   phase 5 or phase 8?
5. **Home Thread growth.** Manual `/new` only, or host-suggested rotation,
   reusing [session continuation](../features/session-continuation.md)?
6. **Memory writes from isolated runs.** Proposed: read and add, tagged with
   their source. Is add still too much for runs that read mail or the web?
7. **Harness-native memory.** Claude Code keeps its own per-`cwd` memory.
   Disable it in bot sessions where the harness allows?
8. **Model-written notification bodies.** Lock-screen privacy. Is a per-bot
   "titles only" level needed?
9. **Budget.** Is the 15-minute floor enough, or is a per-bot daily spend cap
   that pauses the bot also needed?
10. **Carrying uncommitted changes into a delegated bot's checkout.** Default
    on (a reviewer sees what the requester sees) or off?
11. **Pre-approval of default harness launches** sits behind the Agent
    Profile flag today. Proposed: keep the behavior under a setting of its own
    name, carrying the old value, so nothing changes for anyone.
