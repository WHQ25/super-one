# Default launch pre-approval

Collaboration launches of a built-in agent at the user's current defaults can
start without a confirm card. The setting is experimental and off by default:
**Settings → General → Experimental → Pre-approve default launches**
(`defaultLaunchPreapprovalEnabled`). Node hosts opt in separately with
`settings.patch({ patch: { defaultLaunchPreapprovalEnabled: true } })`.

Both settings files fall back to the retired `experimentalAgentProfilesEnabled`
flag until the new key is written, so a user who had turned Agent Profiles on
keeps pre-approval on. Saved Agent Profiles themselves were removed: a one-time
migration (`removeSavedAgentProfilesOnce` in
`apps/desktop/src/main/db/database-migrations.ts`) deleted every non-base
`session_providers` row carrying `config.profile` and moved its sessions to the
harness's base row. Nothing was converted.

## Scope

Each canonical built-in provider row (`<harness>-base`) is a dynamic default
agent. No copy of the user's settings is stored: listings and new launches
resolve current defaults, including model, effort, account, permission, sandbox
and supported options. The ACP default follows the selected protocol agent; an
unresolved ACP agent is never pre-approved. Codex's native `read-only` default
is kept apart from the shared permission modes.

With the setting on, `session_collab_list_agents` marks these agents
`followsDefaults`, and a launch needs no confirmation when it is:

- a local spawn or handoff (not a link, not a remote target);
- in the requesting session's default collaboration directory (the project
  root when the requester itself uses a worktree), or in a host-managed new
  branch or detached worktree of that repository without copying local
  changes;
- at exactly the agent's current defaults: any runtime override, another
  directory, an existing-worktree attach or copied local changes asks as usual.

Task text, name and role are chosen per launch. The pre-approval is reusable
across requesting sessions; it is not tied to one coordinator. A normal one-time
confirmation does not approve future launches.

## Request, start and retries

`session_collab_request` checks every normalized launch; only launches outside
the pre-approved scope appear in the confirm card. A rejected or cancelled mixed
batch creates no grants, and an accepted batch revalidates its pre-approved part
before the grants are written.

The host marks a pre-approved grant (`profileApproval: { source: 'defaults' }`
on desktop, `followsDefaults` on a node); agent input cannot supply this
bookkeeping. `session_collab_start` rechecks it before any side effect and again
after asynchronous project or worktree preparation: turning the setting off, or
the row no longer being a built-in agent, requires a new request. The grant's
runtime fields are refreshed from the current defaults just before the session
is created, so a settings change reaches pending launches; children already
started and their retries keep their initial settings. A grant recorded for a
retired saved Profile no longer qualifies and asks again.

Simultaneous starts of the same caller and launch share one in-flight
operation. A completed retry returns the existing session without resending its
brief; a failed initial send can retry the original stored brief. Durable
grants survive a host restart; in-flight promises are process-local.

## Code

- Gate: `apps/desktop/src/main/session/agent-profile-feature.ts`; node:
  `defaultLaunchPreapprovalEnabled` in `CollaborationDeps`
  (`apps/cli/src/session/collaboration-context.ts`).
- Scope check: `matchesProfileLaunchDefaults` and `profileLaunchConfig` in
  `packages/shared/src/agent-profile-launch.ts`;
  `isPreapprovedProfileLaunch` in
  `apps/desktop/src/main/session/agent-profile-approval.ts`.
- The `agent_profile_approvals` table (`session/agent-profile-approval-schema.ts`)
  is kept so existing databases keep their schema; nothing reads or writes it.
