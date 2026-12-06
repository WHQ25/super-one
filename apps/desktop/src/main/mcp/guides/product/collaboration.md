# SuperOne agent collaboration (`session_collab_*`)

Read this before `session_collab_request`, especially when a child needs an isolated checkout or a different project.

## Three launch modes

| `mode` | Purpose | Request fields | Start `task` | Injection |
|--------|---------|----------------|--------------|-----------|
| `spawn` (default) | Create a **new** child session you keep talking to | `agentId`, `title`, `summary` | Required | Child gets a collaboration **system prompt** naming you as its parent |
| `handoff` | Create a **new top-level sibling** that takes the task over | `agentId`, `title`, `summary` | Required | **None.** No mailbox. The task is delivered as the opening turn with a provenance line naming you. |
| `link` | Mailbox with an **existing** session | `sessionId`, `summary` | Optional opening body; omit for wake-only | Peer is woken via **turn injection** only — never system prompt. Link peers stay top-level in the sidebar (not nested under the initiator). |

`sessionId` for `link` must be a real SuperOne session id (from `@session` mentions or `session_list` / `session_search`). Never invent ids. Do not use `spawn` or `handoff` when the target already exists.

### `spawn` or `handoff`?

Both take the same launch shape (`agentId`, `title`, `summary`, `config`) and a `task` at start. Pick by whether you stay responsible for the work.

| Ask | Use |
|-----|-----|
| Do I need its findings back in *this* conversation (review, parallel fan-out I will merge)? | `spawn` |
| Am I passing the work on for good (next phase, fresh context, unattended follow-up, "continue this in a new session")? | `handoff` |

Handoff consequences, all intentional:

- The new session is **top-level**, listed beside you in the sidebar — not nested under this one.
- It **cannot reply**, and you **cannot** message it with `session_collab_send` (the host returns an error).
- Nothing is inherited: the receiver sees only the `task` body plus a provenance line with your session id, so it can `session_read({ sessionId })` for context. **Write a self-contained brief** — it has no way to ask a follow-up question.
- A handoff receiver may itself hand off / spawn again (nesting limits do not apply to siblings), so chains are fine.

Say what you did in your own reply: the user sees a new top-level session, not a child under yours.

### Side issues: suggest, hand off, or just do it

| You noticed… | Use |
|--------------|-----|
| Something small inside your task, or a fix the user would obviously want now | Just do it |
| A real issue outside your task (bug, cleanup, follow-up) the user may want handled later | `session_suggest_task` — no approval prompt, no waiting; keep working |
| Work that must move on now, or the user asked you to pass it on | `handoff` |

A suggestion is a card the user may launch whenever they like. Launching it is a handoff the click approves: a new top-level session with the `prompt` as its opening turn, running this session's agent, model, and permission mode unless the user picks others on the card. In a git repository it gets a fresh `task/…` branch worktree cut from the current HEAD; a plain folder is shared. Write the `prompt` as self-contained as a handoff brief. Suggest each issue once and never to postpone your own task. You cannot withdraw a card; if a suggestion goes stale, say so in your reply.

## Launch flow

| Step | Action |
|------|--------|
| 1 | **Spawn / handoff:** call `session_collab_list_agents` and choose an `agentId` by its `description`. Only when a launch needs `config` beyond the user's defaults, call it again with that `id` (see [Launch defaults](#launch-defaults-providers-and-accounts)). **Link:** take `sessionId` from `@session` / session tools. |
| 2 | Call `session_collab_request` with one or more launches (`mode` optional, defaults to `spawn`). Spawn/handoff: pass a concise `title` (e.g. a short task title, or `"Name - Role"` when distinguishing multiple agents) and a short `summary` for the user to approve. Link: pass `sessionId` + `summary`. Do not write the brief yet — a rejected request never costs it. |
| 3 | The host asks the user to confirm, except for launches [pre-approved](#pre-approved-launches) by the user's setting. Each approved launch returns its `launchId`. |
| 4 | Call `session_collab_start({ launchId, task })` for every approved launch back-to-back. `task` is the full Markdown brief. Spawn: host creates the child and delivers `task`. Handoff: host creates the sibling and delivers `task`. Link: host binds the peer and wakes it; a `task` becomes the opening mailbox message. A retry with the same `launchId` is idempotent and keeps the first `task`. |
| 5 | Spawn/link only: exchange durable Markdown handoffs with `session_collab_send({ to: sessionId })` and `session_collab_retrieve`. Delivery is push-based; never poll while waiting. Handoff has no step 5. |
| 6 | Leave a spawn child running when its task is done. Settle it only when the user explicitly asks (see [Settle a finished child](#settle-a-finished-child)). |

### Link example

```json
{
  "launches": [
    {
      "mode": "link",
      "sessionId": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
      "summary": "Align with the existing review session on API shape"
    }
  ]
}
```

Then start it with the opening message:

```json
{ "launchId": "<from the request result>", "task": "Please confirm the request/response types for the new endpoint." }
```

### Handoff example

```json
{
  "launches": [
    {
      "mode": "handoff",
      "agentId": "claude-base",
      "title": "Migrate Phase 2",
      "summary": "Continue the migration with phase 2"
    }
  ]
}
```

Then start it with the self-contained brief:

```json
{ "launchId": "<from the request result>", "task": "## Context\nPhase 1 (schema + backfill) is merged on `main`.\n\n## Your task\nImplement phase 2 …\n\n## Done when\n`bun run test` passes." }
```

A single request may mix spawn, handoff and link launches (one confirm card, multiple tabs). The recipes below show request payloads; each launch still gets its `task` at start.

## Launch defaults, providers and accounts

`session_collab_list_agents({ id })` returns the agent's `defaultConfig`, its `models` with their efforts, and `apiProviders`. `defaultConfig` is the user's own launch setup for that agent: model, effort, permission and sandbox mode, and the `apiProviderId` (key or subscription account) their chats run on. Start from it. When it fits the task, leave those `config` fields out and the host applies it. Change a field when the user asks for something else, or when the task needs something the default lacks. Setting `config.model` re-picks the effort and options you leave out for that model; an explicit `effort` or `fastMode` that model cannot carry is rejected.

What you can read to decide, when it matters. The user's instructions decide how to use it; there is no preferred policy:

| Source | Tells you |
|--------|-----------|
| `session_collab_list_agents({ id })` → `apiProviders[]` | Every subscription account (`claude-account:…`, `codex-account:…`) and API key the agent can run on; `keyName` names the account email or key |
| `environment_get_info({ include: ["usage"] })` | One row per quota window of each signed-in subscription, per machine: `usedPercent`, `resetsAt`, and the `apiProviderId` that runs on it. `null` is the harness's default login, reached by omitting `apiProviderId` |
| `environment_get_info()` | Each machine's OS, CPU, GPUs and free memory |
| `session_collab_list_agents` → `environments[]` | The agents each other connected machine can run (see [On another machine](#on-another-machine)) |

Usage and `apiProviderId` belong to the machine that reports them: a launch on another machine uses that machine's ids.

## Pre-approved launches

When the user turns on **Pre-approve default launches** in **Settings →
General → Experimental**, an exact local same-project spawn or handoff of a
built-in `<harness>-base` agent at its current `defaultConfig` needs no
confirmation. Any other launch, including one that changes a `config` field,
asks as usual. Children start on demand.

## Choose `cwd` or `worktree`

Treat `cwd` as the child session's **project identity**, not as a checkout path.

**Default:** omit both when the child can share the current project checkout. That is the right default for **read-only review of the current WIP** (local dirty tree, same branch the parent is on). A worktree is not a free safety layer — it costs setup time, can desync uncommitted state, and is only required when isolation or a different checkout is actually needed.

| Intent | `config.cwd` | `config.worktree` | Result |
|--------|--------------|-------------------|--------|
| Shared checkout (review current WIP, read-only explore, same tree as parent) | Omit it, or use the current project root | **Omit it** | Child uses the current checkout. Prefer this for pure review. |
| Parallel implementers / write isolation in the current project | Omit it, or use the current project root | Set `enabled: true` (`mode: "branch"` + unique `branchName`) | Host creates an isolated checkout; child stays in the current sidebar project. |
| Review a feature branch another implementer already has checked out | Omit it, or use the current project root | Set `enabled: true`, `mode: "detach"`, `baseBranch` = that feature branch | Reviewer gets a detached checkout without competing for the branch. Only when the branch is already owned elsewhere. |
| Work in a genuinely different project/repo | Set it to that project's root | Optional; use it only to isolate work inside that repo | The other project may appear as its own sidebar project. |

### When worktree is **not** needed

| Situation | Why omit worktree |
|-----------|-------------------|
| Code review / design review of the **current** uncommitted or on-branch changes | Shared checkout already has the files; `git status` / `git diff` match the parent. |
| Child task is read-only (report findings, no expected file edits) | Sandbox + permission mode already constrain writes; a second checkout adds cost without isolation benefit. |
| Single implementer already working in the parent session's tree | No branch-ownership conflict to solve. |

Use `sandboxMode` and a clear “review only — do not implement” task when you need guardrails for a shared checkout. Do **not** open a worktree solely because the role is “Reviewer”.

### Anti-patterns

| Do not | Why it is wrong | Use instead |
|--------|-----------------|-------------|
| Open a worktree for every reviewer by default | Unnecessary cost; `carryLocalChanges` can drift from the parent dirty tree; local WIP review becomes harder to verify. | Omit `config.worktree` for review of the current shared checkout. |
| Set `cwd` to `~/.worktrees/<repo>/<leaf>` or another same-repo worktree leaf | It presents a checkout path as a new project and can create a fake sidebar project. | Keep `cwd` at the project root (or omit it). Use `config.worktree` only when isolation is required. |
| Copy the `cwd` returned by `session_collab_start` into a later launch | The returned value is the child's resolved runtime checkout path, not a launch recipe. | Reuse the project root; add a fresh `config.worktree` only if isolation is still required. |
| Launch parallel `branch` or `attach` worktrees on the same branch | Git permits a branch to be checked out in only one worktree. | Give implementers unique `branchName` values; reviewers use shared checkout or `detach` only when reviewing an implementer-owned branch. |
| Set `cwd` merely because the child needs isolation | `cwd` changes project identity; it does not express same-repo isolation. | Express isolation with `config.worktree` when implementers need separate checkouts. |

## `config.worktree` fields

| Field | Meaning |
|-------|---------|
| `enabled` | Set to `true` to request a host-managed worktree. |
| `baseBranch` | Branch, tag, or commit in the project-root repo to start from. |
| `mode` | `branch` creates `branchName`; `detach` checks out `baseBranch` at detached HEAD; `attach` connects to an existing non-main worktree on `baseBranch` (if already checked out there) or creates a new worktree for `baseBranch`. |
| `branchName` | Required with `mode: "branch"`; it must be unique across concurrent worktrees. |
| `carryLocalChanges` | Optional. Copy uncommitted source-checkout changes into the new worktree. Prefer sharing the parent checkout for reviewing local WIP instead of relying on this copy. |

Use `attach` when you want the child to work on an existing branch (or reuse an existing non-main worktree that already has `baseBranch` checked out). If `baseBranch` is checked out in the main project directory, omit `config.worktree` to share it instead. Use `detach` when reviewing a branch that an implementer **already owns** in another worktree and you want a separate read-only/isolated checkout rather than sharing theirs. Pure review of the parent’s current tree does not need `detach`.

## Recipes

### Review current WIP (no worktree)

Default for “review my local changes” / “code review this session’s diff”. Omit `cwd` and `worktree` so the child sees the same checkout as the parent.

```json
{
  "launches": [
    {
      "agentId": "codex-base",
      "title": "Casey - Reviewer",
      "summary": "Review uncommitted WIP (read-only); report bugs with file:line, no fixes"
    }
  ]
}
```

### Parallel implementers in the current project

Omit `cwd`. Give each implementer a unique branch.

```json
{
  "launches": [
    {
      "agentId": "claude-base",
      "title": "Alice - API",
      "summary": "Implement API change + tests",
      "config": {
        "worktree": {
          "enabled": true,
          "baseBranch": "main",
          "mode": "branch",
          "branchName": "feat/api-change"
        }
      }
    },
    {
      "agentId": "codex-base",
      "title": "Blake - UI",
      "summary": "Implement UI change + tests",
      "config": {
        "worktree": {
          "enabled": true,
          "baseBranch": "main",
          "mode": "branch",
          "branchName": "feat/ui-change"
        }
      }
    }
  ]
}
```

### Reviewer for an implementer's already-owned branch

Only when an implementer already has `feat/api-change` checked out in another worktree. Shared checkout cannot hold that branch twice, so the reviewer uses `mode: "detach"`. If you are reviewing the parent’s current dirty tree instead, use **Review current WIP** above — no worktree.

```json
{
  "launches": [
    {
      "agentId": "codex-base",
      "title": "Review feat/api-change",
      "summary": "Review feat/api-change for correctness risks",
      "config": {
        "worktree": {
          "enabled": true,
          "baseBranch": "feat/api-change",
          "mode": "detach"
        }
      }
    }
  ]
}
```

### Child in a different project

Set `cwd` only because this launch targets a genuinely different project root. The optional worktree is then created inside that repo.

```json
{
  "launches": [
    {
      "agentId": "claude-base",
      "title": "OtherApp client change",
      "summary": "Implement the matching client change in OtherApp",
      "config": {
        "cwd": "/Users/you/Code/OtherApp",
        "worktree": {
          "enabled": true,
          "baseBranch": "main",
          "mode": "branch",
          "branchName": "feat/client-change"
        }
      }
    }
  ]
}
```

## On another machine

Every mode works with another connected machine: `session_collab_list_agents` lists them under `environments[]` with the agents each one can run, and the launch passes that `environmentId` as `environment`. Use it for a heavy job or a toolchain this machine lacks.

- A `spawn` child or `handoff` session works in a fresh worktree and branch of the same repository on that machine, cloned there when missing. A project without an origin remote cannot run elsewhere.
- It starts from what is pushed. The approval card warns about unpushed commits and uncommitted files. `cwd`, `worktree` (including `branchName`) and `carryLocalChanges` do not apply: the host names the branch from the grant. An `apiProviderId` must be one of that machine's own (`session_collab_list_agents({ id, environment })` → `apiProviders[]`); omit it for that machine's default.
- Unpushed work it needs, and the results it produces, travel as described in [Moving code between machines](#moving-code-between-machines).
- The mailbox works as for a local child. `session_collab_retrieve` reports its `state` from that machine, or `unreachable` while it is offline.
- A `link` to a session on another machine passes its `sessionId` with that `environment`. The peer's mailbox moves here: it messages you and its other links here, cannot launch sessions on its machine, and cannot be linked from a session there. A session that already has collaboration peers on its own machine cannot be linked from here, and a desktop node cannot link its sessions out.
- A remote child cannot launch children.

### Moving code between machines

Move code yourself; do not hand the transfer to the user. Tracked code moves as commits on a branch, so deletions and renames arrive and nothing on the other side is overwritten. Choose the transport by what is moving:

| Moving | Transport |
|--------|-----------|
| Work ready for review or CI | Push the branch to the shared remote (or open a PR), report the branch name, and fetch it on the other machine. |
| Unfinished work, or work not meant for the remote yet | Direct git between the two checkouts over SSH. A Tailscale address is an SSH route too. |
| Files git does not track: ignored config, build output, data, a folder that is not a repository | `scp <file> <host>:<path>`, or `rsync -a <dir>/ <host>:<dir>/` for a directory, over the same SSH route. |
| Unfinished work when neither machine can SSH to the other | Push it to the shared remote as a `wip/<topic>` branch and delete that branch once the peer has fetched it. When the user has said the work stays off the remote, report that the machines have no route. |

Direct git needs one machine that can SSH to the other. The session on that machine runs both directions:

1. Learn the peer's checkout. `session_collab_start` returns a remote child's `config.cwd` and `config.branch`. Otherwise exchange the repository path (`git rev-parse --show-toplevel`; a worktree path works), the branch and `git rev-parse HEAD` over the mailbox.
2. Find the route: a host in `~/.ssh/config`, or the peer's name in `tailscale status`. Confirm it is that checkout: `ssh -o BatchMode=yes <host> git -C <repo path> rev-parse HEAD` must print the sha the peer reported. `BatchMode` fails instead of prompting. Do not guess hosts or install keys. If it fails, let the peer try towards you.
3. Only commits travel. On a branch the session owns, commit. In the user's checkout, leave their uncommitted work off their branch: `git stash create` prints a snapshot commit of the tracked changes and leaves the working tree, index and HEAD alone. It skips untracked files and prints nothing for a clean tree. Push that sha in place of `HEAD`.

```bash
# Take the peer's branch. It lands in a remote-tracking ref, so no local branch moves.
git fetch <host>:<repo path> <branch>:refs/remotes/<peer>/<branch>
git merge --ff-only <peer>/<branch>

# Give the peer your work. Use a name that is not checked out there: git refuses to push to a checked-out branch.
git push <host>:<repo path> HEAD:refs/heads/<new-branch>
```

After a push, send the peer the branch name; it runs `git merge --ff-only <new-branch>`. When a fast-forward is refused the branches have diverged: rebase or merge on purpose, and never force-push or reset the peer's branch.

A child starts working as soon as it receives `task`, on the pushed base:

- **Spawn:** when the child needs unpushed work, say in `task` that its base arrives as `<new-branch>` and that it waits for your message before editing. Push, then message it.
- **Handoff:** the receiver cannot be messaged. Push the work before the launch, or put this machine's host, repository path and branch in the brief so the receiver fetches it itself.

## Permission and sandbox

The agent's `defaultConfig` (`session_collab_list_agents({ id })`) carries the user's default `permissionMode` and `sandboxMode`. Nobody watches child or handoff sessions: a mode that asks before acting waits on the user, who is notified. Mode names differ per harness: Claude-family `default`, `acceptEdits`, `plan`, `auto`, `dontAsk`, `bypassPermissions`; Codex `default`, `auto`, `bypassPermissions`; ACP `default`, `plan`, `auto`, `bypassPermissions`; Cursor `agent`, `plan`, `bypassPermissions`; DeepSeek `plan`, `default`, `bypassPermissions`. The approval dialog shows the mode, and the user can change it there.

## Settle a finished child

Do not settle a spawn child on your own. Settle it only when the user explicitly asks you to:

```json
session_cleanup({ action: "settle", sessionIds: ["<child session id>"] })
```

Settle stops that child's running agent and moves it out of the active list. The transcript stays, and the user can still open the session. Settling a parent also settles its spawn children, but the host refuses that settle while any spawn child is still running (streaming, background work, waiting on approval, or an open voice call). Leave the parent active until those children are idle. Do not settle a handoff session (it is not yours to retire) or a link peer you did not launch for this task. `action: "unsettle"` puts that session back on the active list, leaves its children as they are, and does not restart its agent.

## Mailbox

Your peers are your spawn parent or children and your started link peers — never a handoff session. The host decides who may message whom from the calling session, so there is nothing to remember: address a peer by its session id in `session_collab_send({ to })`. Omitting `to` messages a spawn child's parent, or otherwise your only peer. Any number of sessions may link the same session, including a spawn child, so a session can have several link peers.

`session_collab_retrieve` always lists your peers (`sessionId`, `name`, `relation`: `parent` / `child` / `link`), even when no message is waiting. Call it to find out who you can message, for example after your context was compacted. Pass `from` to read only some peers. On the desktop, each child peer also reports `state` (`running`, `awaiting_approval`, `stalled`, `idle`, `error`, or `unreachable` for a child on a machine that is offline), `lastActivityAt`, and the `runningTool` it is waiting on.

A child reports by messaging you, which wakes you. If a spawn child stops (idle or error, after its background work) without messaging you since its last input, the host wakes you once with a single line naming the child and its status; call `session_collab_retrieve` for details. Approval prompts and stalls (no activity for 10 minutes) notify the user, not you, and a run the user stopped wakes nobody.

When the user takes a spawn child over, or no longer needs you to supervise it, call `session_collab_detach({ sessionId })`. Its stops and messages stop waking you, the mailbox closes both ways, and queued wakes are withdrawn; the result carries any unread messages from the child. The child becomes an independent top-level session the user directs: it leaves your tree in the sidebar, settling or deleting you no longer touches it, and it can no longer message you. To work with it again, request a `link` launch to that session.

Only the main thread may call the mailbox tools; subagents are denied.

Write `session_collab_send` content as structured Markdown. Use `clientMessageId` when a send may be retried. After sending, continue other work or end the turn. When a collaboration wake arrives, call `session_collab_retrieve`; an `empty` result is not a reason to sleep or poll.
