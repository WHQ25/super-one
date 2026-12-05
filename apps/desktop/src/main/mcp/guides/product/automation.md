# SuperOne project automations (`automation_*`)

An automation is a saved prompt the scheduler hands to a fresh agent session on a
cron or one-time trigger. It belongs to one project.

| Tool | Use |
|---|---|
| `automation_list` | Read existing automations. Call it first — `update` and `delete` need an `id` from here. |
| `automation_apply` | Create or update one. Subject to the session permission layer (prompts for confirmation when required; auto-allowed for a bot's own routines). |
| `automation_delete` | Remove one by `id`. Subject to the session permission layer (prompts for confirmation when required; auto-allowed for a bot's own routines). |

## Create vs update

`action: "create"` requires `name`, `prompt` and `schedule`. `agentConfig` is optional.

`action: "update"` requires `id` plus any subset of `name` / `prompt` / `enabled` /
`schedule` / `agentConfig`. Pausing an automation is `enabled: false`, not a delete.

## Another bot's routines

The main bot reaches another bot's routines by naming it: `automation_list` with
`botId` lists them, wherever that bot runs, and the same `botId` goes with the
`automation_apply` update or the `automation_delete` that follows. A bot on
another computer or in a sandbox keeps its routines there: when that computer
cannot be reached the call says so and nothing is changed. Its routines always
run with the bot's own harness, permission mode and sandbox mode.

## `schedule`

Machine fields drive the scheduler; the preset fields are UI hints that make the
editor render the same choice the user would have picked by hand.

| Field | When | Meaning |
|---|---|---|
| `type` | always | `"one-time"` or `"recurring"` |
| `runAt` / `runAts` | `type: "one-time"` | ISO timestamp, or array of ISO timestamps (auto-disables after the last one runs) |
| `cron` / `crons` | `type: "recurring"` | Cron expression (e.g. `"0 9 * * *"`), or array of cron expressions when times differ across days or minutes |
| `preset` | optional | `hourly` / `daily` / `weekly` / `monthly` / `custom` — how the editor renders it |
| `timeOfDay` / `timesOfDay` | `daily` / `weekly` / `monthly` presets | `HH:mm` (or array of `HH:mm` for multiple daily times), local time |
| `dayOfWeek` / `weeklySchedules` | `weekly` preset | Array of `0`=Sunday … `6`=Saturday, or `[{ day, times }]` for per-weekday multiple times |
| `dayOfMonth` / `monthlySchedules` | `monthly` preset | Array of `1`–`31`, or `[{ day, times }]` for per-day multiple times |
| `minuteOfHour` / `minutesOfHour` | `hourly` preset | `0`–`59`, or array of `0`–`59` |
| `summary` | always | Natural language, in the user's language |

`summary` is not decoration: it is the only description of the schedule the user
sees in the list and in the confirmation dialog. A cron expression there reads as
an unreviewed change. Write it the way the user would say it — `"Every weekday at
9:00 AM"`, `"每天上午 9 点"`, `"Once on 3 May at 14:00"`.

## `agentConfig`

Which harness runs the automation. Only `type` is required
(`claude` | `codex` | `acp` | `opencode`). Creating without `agentConfig` — or
passing a partial config for the same harness — inherits the calling session's
harness, `model`, `effort`, `apiProviderId`, and `acpAgentId`, while defaulting
permissions for unattended runs (`bypassPermissions` for Claude/ACP, `auto` for
Codex, sandbox off). Falls back to Claude when the session has no supported
harness.

Prefer the unified fields — they mean the same thing across harnesses:

| Field | Notes |
|---|---|
| `model` | Harness model id |
| `effort` | Claude levels, Codex reasoning, ACP mode ids |
| `permissionMode` | Prefer `bypassPermissions`: nobody is watching an automation run, so a mode that stops for approval simply never finishes |
| `sandboxMode` | `off` / `on` / `auto` — Claude only, ignored elsewhere |
| `apiProviderId` | Third-party provider credential id (claude / codex) |
| `acpAgentId` | ACP only, e.g. `grok-build` |
| `agentName` | Claude only: a named agent profile |
| `worktree` | `{ kind: "local" }` (default), `{ kind: "existing", path, branch? }`, or `{ kind: "create", baseBranch, mode?, branchName?, carryLocalChanges? }` |

Two legacy Codex aliases still parse, but write the unified field instead:
`reasoningEffort` → `effort`, and `permissionPreset` → `permissionMode`
(`full-access` ≈ `bypassPermissions`).

## Approval

`automation_apply` and `automation_delete` go through the session permission layer
(auto-mode / policy / bypass modes, or the confirmation dialog when prompted;
auto-allowed for a bot's own routines). When the confirmation dialog opens, the
user reviews the prompt, the schedule and the harness, and it is also where they
downgrade permission or sandbox settings. Requesting an autonomous configuration
is therefore safe by construction — propose what the task actually needs.
