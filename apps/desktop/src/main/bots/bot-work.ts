/**
 * Work sessions (docs/features/bots.md §Work sessions). A bot hands work to
 * sessions it starts with the collaboration tools. They always run inside the
 * bot's environment: on this machine, with a cwd in `BOT_HOME` or one of the
 * bot's checkouts, and a permission mode no higher than the bot's. A launch
 * that names anything else is refused; inside, the bot's confirm card is the
 * standing consent, so no launch confirmation is asked.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { PermissionMode, SessionAgentLaunchProposal } from '@superone/shared/agent-types'
import { BOT_GIT_PUSH_RULES, botPermissionMode, permissionModeRank } from '@superone/shared/bot'
import { listBotWorkSessionsToReattach, moveSessionToProject, type BotRow } from '../db-bots'
import { addRecentFolder, getProjectId } from '../recent-folders'
import { notifySessionList } from '../session-list-watch'
import { createBotCheckout, isBotCheckoutPath } from './bot-checkouts'
import type { BotService } from './bot-service'

export const BOT_WORK_PROTOCOL = [
  '',
  'Repositories and work sessions:',
  '- You work on a repository only in a checkout of your own. Start a work session with session_collab_request and set config.cwd to the repository\'s path from your definition; the host makes a checkout under your home on a branch bot/<you>/<topic>. Other paths, other machines and repositories not on your list are refused.',
  '- Work sessions run in your environment with your memory and permissions, report back to you with session_collab_send, and need no approval to start. Settle or remove the ones you no longer need.',
  '- Parallelize independent work: whenever tasks span multiple repositories, branches, or independent modules/investigations without data dependencies, launch multiple work sessions concurrently (e.g. multiple entries in a single session_collab_request call) instead of serializing them; each receives its own isolated checkout.',
  BOT_GIT_PUSH_RULES,
]

/** A bot session that may start work sessions: home, run or room — not a work session or a review fork. */
export function botLaunchParent(bots: BotService | null, sessionId: string): BotRow | null {
  if (!bots?.isEnabled()) return null
  const owner = bots.sessionBot(sessionId)
  return owner && !owner.review && owner.role !== 'work' ? owner.bot : null
}

function isInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path))
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep))
}

function cappedMode(bot: BotRow, requested: PermissionMode | undefined): PermissionMode | undefined {
  const ceiling = botPermissionMode(bot.spec!.runtime)
  if (!requested) return ceiling
  return permissionModeRank(requested) > permissionModeRank(ceiling) ? ceiling : requested
}

/**
 * Hold each launch to the bot's environment. A cwd that names one of the
 * bot's repositories becomes a fresh checkout of it; `BOT_HOME` and existing
 * bot checkouts are kept; anything else throws.
 */
export async function prepareBotLaunches(bot: BotRow, launches: SessionAgentLaunchProposal[]): Promise<SessionAgentLaunchProposal[]> {
  const home = bot.homePath
  if (!home || !bot.spec) throw new Error(`Bot not found: ${bot.id}`)
  if (bot.spec.computer.kind !== 'host') throw new Error('This bot runs on another computer; its work sessions are started there.')
  const prepared: SessionAgentLaunchProposal[] = []
  for (const launch of launches) {
    const mode = launch.mode ?? 'spawn'
    if (mode !== 'spawn') throw new Error('A bot starts work sessions (spawn); it does not link to or hand off to other sessions.')
    if (launch.config.remote) throw new Error('A bot\'s work sessions run on its own computer.')
    if (launch.config.worktree?.enabled) throw new Error('Set config.cwd to one of your repositories; the host makes your checkout.')
    const requested = launch.config.cwd?.trim() ? resolve(launch.config.cwd.trim()) : home
    let cwd: string
    if (isBotCheckoutPath(bot, requested) || resolve(requested) === resolve(home)) {
      if (!existsSync(requested)) throw new Error(`Working directory does not exist: ${requested}`)
      cwd = requested
    } else if (isInside(home, requested)) {
      cwd = requested
    } else {
      const checkout = await createBotCheckout(bot, { target: requested, topic: launch.name || launch.role || launch.summary || 'work' })
      cwd = checkout.path
    }
    const permissionMode = cappedMode(bot, launch.config.permissionMode as PermissionMode | undefined)
    const { worktree: _worktree, ...config } = launch.config
    prepared.push({ ...launch, mode: 'spawn', config: { ...config, cwd, ...(permissionMode ? { permissionMode } : {}) } })
  }
  return prepared
}

function resolveMainRepoFromDotGit(worktreePath: string): string | null {
  try {
    const dotGit = readFileSync(join(worktreePath, '.git'), 'utf8')
    const match = /^gitdir:\s*(.+)$/m.exec(dotGit)
    if (!match?.[1]) return null
    const gitdir = resolve(worktreePath, match[1].trim())
    const commondir = readFileSync(join(gitdir, 'commondir'), 'utf8').trim()
    if (!commondir) return null
    const repoPath = dirname(resolve(gitdir, commondir))
    return existsSync(repoPath) ? repoPath : null
  } catch {
    return null
  }
}

export function reattachBotWorkSessions(): number {
  let moved = 0
  const notified = new Set<string>()
  for (const row of listBotWorkSessionsToReattach()) {
    const repoPath = resolveMainRepoFromDotGit(row.worktreePath)
    if (!repoPath || isInside(row.homePath, repoPath)) continue
    let projectId = getProjectId(repoPath)
    if (!projectId) {
      addRecentFolder(repoPath)
      projectId = getProjectId(repoPath)
    }
    if (!projectId) continue
    moveSessionToProject(row.sessionId, projectId)
    moved += 1
    notified.add(repoPath)
  }
  for (const repoPath of notified) notifySessionList(repoPath)
  return moved
}
