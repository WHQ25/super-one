/**
 * Work sessions of a bot that runs on this node (docs/features/bots.md §On a
 * paired node), the node's side of the desktop's `bots/bot-work.ts`. A bot's
 * own session (home, run, room) starts work sessions only inside its home
 * here, as spawns, with a permission mode no higher than its own; inside,
 * the bot's definition is the standing consent, so no confirmation is asked.
 * The child is the bot's `work` session.
 */

import { relative, resolve, sep } from 'node:path'
import type { PermissionMode, SessionAgentLaunchProposal } from '@superone/shared/agent-types'
import { permissionModeRank } from '@superone/shared/bot'
import type { NodeSessionRecord, SessionBotOwner } from '@superone/runtime/session'
import { CollaborationError } from '@superone/runtime/collaboration'

/** The bot whose own session this is, when it may start work sessions. */
export function botLaunchOwner(session: Pick<NodeSessionRecord, 'botOwner'> | null | undefined): SessionBotOwner | null {
  const owner = session?.botOwner
  return owner && owner.role !== 'work' ? owner : null
}

export function isInsideDir(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path))
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep))
}

function cappedMode(requested: string | null | undefined, ceiling: string | null | undefined): PermissionMode | undefined {
  if (!ceiling) return undefined
  if (!requested) return ceiling as PermissionMode
  return (permissionModeRank(requested as PermissionMode) > permissionModeRank(ceiling as PermissionMode) ? ceiling : requested) as PermissionMode
}

/**
 * Hold each launch to the bot's home: a spawn whose cwd (default: the home)
 * is inside it, no host-made worktree (it would land outside the home), and
 * the bot's permission mode as the ceiling. `requestedModes[i]` is what the
 * bot asked for launch i (normalized launches carry the safe default instead).
 */
export function holdBotLaunches(
  parent: Pick<NodeSessionRecord, 'permissionMode'>,
  homePath: string,
  launches: SessionAgentLaunchProposal[],
  requestedModes: ReadonlyArray<string | null | undefined> = [],
): SessionAgentLaunchProposal[] {
  return launches.map((launch, index) => {
    const mode = launch.mode ?? 'spawn'
    if (mode !== 'spawn') throw new CollaborationError('A bot starts work sessions (spawn); it does not link to or hand off to other sessions.', 'failed_precondition')
    const config = { ...launch.config } as SessionAgentLaunchProposal['config'] & { worktreePath?: string }
    if (config.worktree?.enabled) {
      throw new CollaborationError(`Make your worktree under your home (${homePath}) and set config.cwd to it; the host makes none for you here.`, 'failed_precondition')
    }
    const cwd = resolve(config.worktreePath?.trim() || config.cwd?.trim() || homePath)
    if (!isInsideDir(homePath, cwd)) {
      throw new CollaborationError(`A bot's work sessions run inside its home (${homePath}); ${cwd} is outside it.`, 'failed_precondition')
    }
    const { worktree: _worktree, worktreePath: _path, ...rest } = config
    const permissionMode = cappedMode(requestedModes[index], parent.permissionMode)
    return { ...launch, mode: 'spawn', config: { ...rest, cwd, ...(permissionMode ? { permissionMode } : {}) } }
  })
}
