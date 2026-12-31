/**
 * Work sessions (docs/features/bots.md §Work sessions). A bot hands work to
 * sessions it starts with the collaboration tools. They always run inside the
 * bot's environment: on this machine, with a cwd in `BOT_HOME` or one of the
 * bot's checkouts, a permission mode no higher than the bot's, and the bot's
 * harness sandbox where the session's harness has one. A launch that names
 * anything else is refused; inside, the bot's confirm card is the standing
 * consent, so no launch confirmation is asked.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { HarnessId, PermissionMode, SandboxMode, SessionAgentLaunchProposal } from '@superone/shared/agent-types'
import { botPermissionCeiling, permissionModeRank, permissionModeWithin, type BotRole } from '@superone/shared/bot'
import { codexPresetForPermissionMode } from '@superone/shared/harness/harness-sandbox'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import { detachSpawnChild } from '@superone/runtime/collaboration'
import { getDb } from '../db/database'
import { getBotSessionRole, saveBotSessionRole } from '../db/db-bot-home'
import {
  botForSession,
  getBotSessionControl,
  listBotWorkSessionsToReattach,
  markGrantsBotParent,
  moveSessionToProject,
  setBotSessionControl,
  type BotRow,
} from '../db/db-bots'
import { clearSessionUnread, projectPathOfSession } from '../db/db-sessions'
import { addRecentFolder, getProjectId } from '../recent-folders'
import { notifyBotList, notifySessionList } from '../session/session-list-watch'
import { notifyCollaborationSessionsChanged, sessionTitle } from '../session/collaboration-host'
import { collaborationStore, notifyCollaborationMailboxChanged } from '../session/collaboration-mailbox'
import { startedCollaborationWakeQueue } from '../session/collaboration-wakes'
import log from '../logger'
import { createBotCheckout, isBotCheckoutPath } from './bot-checkouts'
import { getBotWorkRequests } from './bot-work-requests'
import type { BotService } from './bot-service'

const WORK_SESSION_RULE =
  '- Work sessions run in your environment with your memory, report back to you with session_collab_send, and need no approval to start. They start in auto mode unless you name another, and never above your own permission mode. When a finished work session is no longer needed, settle it with `session_cleanup({ action: "settle", sessionIds: [...] })` (or remove it with `action: "delete"`) so it leaves the active session list; do not use `session_collab_detach` for cleanup, as detaching only stops supervision and leaves the session active for the user.'
const WORK_REQUEST_RULE = '- When a work session waits on a permission prompt, a question or a plan, the host gives you a turn with the request and you decide it with work_session_answer. You answer for what you allow; a request that needs the user stays with the user.'
const PARALLEL_WORK_RULE = '- Parallelize independent work: whenever tasks span multiple projects, branches, or independent modules/investigations without data dependencies, launch multiple work sessions concurrently (e.g. multiple entries in a single session_collab_request call) instead of serializing them; each receives its own isolated checkout.'
const HOME_DELEGATION_RULE = '- Delegate longer or heavier tasks to worker sessions (`session_collab_request`): keep your Home Thread for quick answers, lookups, bot management, and small 1–2 file edits without long build/test loops; hand off multi-file features, refactors, debugging, or test/build runs to worker sessions once the goal is clear so the Home Thread stays responsive without forcing the user to steer and preserves its context window.'

export const BOT_WORK_PROTOCOL = [
  '',
  'Projects and work sessions:',
  '- You work on a project only in a checkout of your own. Start a work session with session_collab_request (pass a concise task title and summary) and set config.cwd to the project\'s path from your definition; the host makes a checkout under your home on a branch bot/<you>/<topic>. Other paths, other machines and projects not on your list are refused.',
  WORK_SESSION_RULE,
  WORK_REQUEST_RULE,
  PARALLEL_WORK_RULE,
]

export function botWorkProtocol(input: {
  isMain: boolean
  role: BotRole
  projectPaths?: readonly string[]
}): string[] {
  const projectPaths = input.projectPaths ?? []
  if ((input.role === 'home' || input.role === 'voice') && (input.isMain || projectPaths.length > 0)) {
    const scopeLine = input.isMain
      ? '- In your Home Thread, you may directly inspect and edit added project main worktrees on this machine for small, focused edits without launching a work session.'
      : `- In your Home Thread, your added project main worktrees (${projectPaths.join(', ')}) are available for direct small, focused edits without starting a work session.`
    const workerPathLine = input.isMain
      ? '- Worker sessions started via session_collab_request still cannot edit the main worktree directly: always set config.cwd to the project path so the host creates an isolated checkout under your home on a branch bot/<you>/<topic>.'
      : '- Worker sessions started via session_collab_request still cannot edit the main worktree directly: always set config.cwd to the project path so the host creates an isolated checkout under your home on a branch bot/<you>/<topic>. Other paths, other machines and projects not on your list are refused.'
    return [
      '',
      'Projects and work sessions:',
      HOME_DELEGATION_RULE,
      scopeLine,
      workerPathLine,
      WORK_SESSION_RULE,
      WORK_REQUEST_RULE,
      PARALLEL_WORK_RULE,
    ]
  }
  return BOT_WORK_PROTOCOL
}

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

/** What `prepareBotLaunches` has to know of a launch beyond its proposal. */
export interface BotLaunchWorker {
  /** The harness the work session runs on: its agent's, which need not be the bot's. */
  harnessId: HarnessId
  /** The permission mode the bot named itself; a profile's or the user's default does not count. */
  requested?: PermissionMode
  /**
   * The sandbox mode the bot asked for, or else the user's default for this
   * agent. It counts only when it turns the sandbox on: the bot's own sessions
   * start on the platform's default whatever the user's default says, and a
   * work session is never less contained than they are.
   */
  sandboxMode?: SandboxMode
}

/**
 * The mode a work session starts in: the one the bot named, or `auto` so it
 * does not stop for every approval, never above the bot's own mode, and said
 * in the modes of the session's harness. Undefined for a harness without
 * modes (OpenCode: its own configuration decides).
 */
function workPermissionMode(bot: BotRow, worker: BotLaunchWorker): PermissionMode | undefined {
  if (HARNESS_LAUNCH_OPTIONS[worker.harnessId].permissionModes.length === 0) return undefined
  const ceiling = botPermissionCeiling(bot.spec!.runtime)
  const wanted = worker.requested ?? 'auto'
  const allowed = permissionModeRank(wanted) > permissionModeRank(ceiling) ? ceiling : wanted
  const mode = permissionModeWithin(worker.harnessId, allowed)
  if (!mode) throw new Error(`${worker.harnessId} has no permission mode within ${allowed}, the most ${bot.name} may use. Start this work session on another agent.`)
  return mode
}

/**
 * The harness sandbox a work session starts in. A bot that runs in it keeps
 * its work sessions in it where their harness has one (`on` stands in for a
 * mode it lacks). Otherwise the launch may turn the sandbox on but never off:
 * it starts as the bot's own sessions do, on the platform's default
 * (undefined here), and unsandboxed only for a bot that is set so.
 */
function workSandboxMode(bot: BotRow, worker: BotLaunchWorker): SandboxMode | undefined {
  const own = bot.spec!.runtime.sandboxMode
  const offered = HARNESS_LAUNCH_OPTIONS[worker.harnessId].sandboxModes
  const stricter = worker.sandboxMode && worker.sandboxMode !== 'off' ? worker.sandboxMode : undefined
  if (own && own !== 'off') return offered.includes(own) ? own : offered.includes('on') ? 'on' : stricter
  if (stricter) return stricter
  return own === 'off' && offered.includes('off') ? 'off' : undefined
}

/**
 * Hold each launch to the bot's environment. A cwd that names one of the
 * bot's repositories becomes a fresh checkout of it; `BOT_HOME` and existing
 * bot checkouts are kept; anything else throws. `workers` names, launch by
 * launch, the harness it runs on and the mode the bot asked for.
 */
export async function prepareBotLaunches(bot: BotRow, launches: SessionAgentLaunchProposal[], workers: BotLaunchWorker[]): Promise<SessionAgentLaunchProposal[]> {
  const home = bot.homePath
  if (!home || !bot.spec) throw new Error(`Bot not found: ${bot.id}`)
  if (bot.spec.computer.kind !== 'host') throw new Error('This bot runs on another computer; its work sessions are started there.')
  if (bot.pausedAt) throw new Error(`${bot.name} is paused, so it starts no work sessions. Tell the user to resume it first.`)
  const prepared: SessionAgentLaunchProposal[] = []
  for (const [index, launch] of launches.entries()) {
    const worker = workers[index]
    if (!worker) throw new Error(`Unknown agent for launch ${launch.launchId}`)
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
      const checkout = await createBotCheckout(bot, { target: requested, topic: launch.title || launch.name || launch.summary || 'work' })
      cwd = checkout.path
    }
    const permissionMode = workPermissionMode(bot, worker) ?? HARNESS_LAUNCH_OPTIONS[worker.harnessId].defaultPermissionMode
    const sandboxMode = workSandboxMode(bot, worker)
    // What the request, a profile or the launch defaults put there is not the bot's to use: every permission field is set here.
    const { worktree: _worktree, additionalDirectories: _additionalDirectories, permissionMode: _mode, codexPermissionPreset: _preset, sandboxMode: _sandbox, ...config } = launch.config as SessionAgentLaunchProposal['config'] & { additionalDirectories?: unknown }
    prepared.push({
      ...launch,
      mode: 'spawn',
      config: {
        ...config,
        cwd,
        permissionMode,
        // Codex runs on the preset, not the mode.
        ...(worker.harnessId === 'codex' ? { codexPermissionPreset: codexPresetForPermissionMode(permissionMode) } : {}),
        ...(sandboxMode ? { sandboxMode } : {}),
      },
    })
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

function requireWorkSessionOwner(bots: BotService, sessionId: string): BotRow {
  const owner = bots.sessionBot(sessionId)
  if (!owner || owner.role !== 'work') {
    throw new Error(`Not a bot work session: ${sessionId}`)
  }
  return owner.bot
}

/**
 * Make a work session an independent top-level session: its spawn grant
 * becomes a handoff, so it leaves its parent's children and mailbox.
 */
export function detachBotWorkSession(sessionId: string, emitEvent = true): void {
  const store = collaborationStore()
  const grant = store.spawnGrantForChild(sessionId)
  if (!grant) return
  const wakes = startedCollaborationWakeQueue() ?? { cancelQueued: () => {} }
  const result = detachSpawnChild(store, wakes, grant.parent_session_id, sessionId, sessionTitle)
  if (!result.alreadyDetached) {
    notifyCollaborationMailboxChanged(grant.parent_session_id)
    notifyCollaborationMailboxChanged(result.sessionId)
    notifyCollaborationSessionsChanged()
    if (emitEvent) {
      const role = getBotSessionRole(getDb(), sessionId)
      const botId = role?.botId ?? botForSession(sessionId)?.botId ?? null
      if (botId) {
        const previousController = getBotSessionControl(sessionId) === 'user' ? 'user' : 'bot'
        controlChangeListener?.({
          botId,
          sessionId,
          previousController,
          newController: 'user',
          previousParentSessionId: grant.parent_session_id,
          newParentSessionId: null,
          reason: 'detach',
        })
      }
    }
  }
}

export type BotWorkControlChangeListener = (event: {
  botId: string
  sessionId: string
  previousController: 'bot' | 'user'
  newController: 'bot' | 'user'
  previousParentSessionId: string | null
  newParentSessionId: string | null
  reason: 'takeover' | 'handback' | 'replace' | 'detach'
}) => void

let controlChangeListener: BotWorkControlChangeListener | null = null

export function setBotWorkControlChangeListener(listener: BotWorkControlChangeListener | null): void {
  controlChangeListener = listener
}

function resolveHandbackParentSessionId(bots: BotService, bot: BotRow, workSessionId: string): string | null {
  const db = getDb()
  const workRole = getBotSessionRole(db, workSessionId)
  let candidate = workRole?.supervisingParentSessionId ?? null
  const visited = new Set<string>()
  while (candidate && !visited.has(candidate)) {
    visited.add(candidate)
    const owner = bots.sessionBot(candidate)
    if (owner && owner.bot.id === bot.id && owner.role === 'home' && !owner.review) {
      const parentRole = getBotSessionRole(db, candidate)
      if (!parentRole?.settledAt) return candidate
      candidate = parentRole.successorSessionId ?? null
      continue
    }
    break
  }
  return null
}

export async function takeOverBotWorkSession(bots: BotService, sessionId: string): Promise<{ botControl: 'user' }> {
  const bot = requireWorkSessionOwner(bots, sessionId)
  const previousControl = getBotSessionControl(sessionId)
  const previousParentSessionId = collaborationStore().spawnGrantForChild(sessionId)?.parent_session_id ?? null
  if (previousParentSessionId) {
    saveBotSessionRole(getDb(), {
      sessionId,
      botId: bot.id,
      role: 'work',
      supervisingParentSessionId: previousParentSessionId,
      createdAt: new Date().toISOString(),
    })
  }
  setBotSessionControl(sessionId, 'user')
  getBotWorkRequests()?.release(sessionId)
  detachBotWorkSession(sessionId, false)
  notifySessionList(projectPathOfSession(sessionId), sessionId)
  notifyBotList()
  if (previousControl !== 'user') {
    controlChangeListener?.({
      botId: bot.id,
      sessionId,
      previousController: 'bot',
      newController: 'user',
      previousParentSessionId,
      newParentSessionId: null,
      reason: 'takeover',
    })
    const title = sessionTitle(sessionId)?.trim() || sessionId.slice(0, 8)
    const notice = `The user took over work session "${title}" (${sessionId}). You no longer control or need to manage this session.`
    const parentOwner = previousParentSessionId ? bots.sessionBot(previousParentSessionId) : null
    const parentRole = previousParentSessionId ? getBotSessionRole(getDb(), previousParentSessionId) : null
    const parentSettled = (() => {
      if (!previousParentSessionId) return true
      if (parentRole?.settledAt) return true
      try {
        const r = getDb().prepare('SELECT is_settled FROM sessions WHERE id = ?').get(previousParentSessionId) as { is_settled?: number } | undefined
        return Number(r?.is_settled) === 1
      } catch {
        return false
      }
    })()
    const authorizedParentId = previousParentSessionId
      && parentOwner
      && parentOwner.bot.id === bot.id
      && !parentOwner.review
      && parentOwner.role !== 'work'
      && !parentSettled
      ? previousParentSessionId
      : null
    if (authorizedParentId) {
      try {
        await bots.forwardToBot(bot.id, notice, { sessionId: authorizedParentId })
      } catch (err) {
        log.warn('[bots] failed to notify bot %s of work session takeover %s: %s', bot.id, sessionId, String(err))
      }
    } else {
      log.info('[bots] skipped direct takeover notice for %s (%s): no authorized active parent session', bot.id, sessionId)
    }
  }
  return { botControl: 'user' }
}

export async function handbackBotWorkSession(
  bots: BotService,
  sessionId: string,
  messageId?: string,
): Promise<{ botControl: 'bot' }> {
  const bot = requireWorkSessionOwner(bots, sessionId)
  if (bot.pausedAt) throw Object.assign(new Error(`${bot.name} is paused. Resume it before handing this session back.`), { code: 'failed_precondition' })
  const previousControl = getBotSessionControl(sessionId)
  setBotSessionControl(sessionId, 'bot')
  bots.markSessionSeen(sessionId)
  clearSessionUnread(sessionId)
  const preservedParentId = resolveHandbackParentSessionId(bots, bot, sessionId)
  const targetParentSessionId = preservedParentId ?? (await bots.openHome(bot.id)).sessionId
  const title = sessionTitle(sessionId)?.trim() || sessionId.slice(0, 8)
  const store = collaborationStore()
  const existingGrant = store.spawnGrantForChild(sessionId)
  const previousParentSessionId = existingGrant?.parent_session_id ?? null
  if (existingGrant && existingGrant.parent_session_id !== targetParentSessionId) {
    detachBotWorkSession(sessionId, false)
  }
  if (!existingGrant || existingGrant.parent_session_id !== targetParentSessionId) {
    const launchId = `handback-${sessionId}-${Date.now()}`
    const grantId = store.createGrant({
      kind: 'spawn',
      parentSessionId: targetParentSessionId,
      childSessionId: sessionId,
      agentId: bot.spec?.runtime.harnessId ?? 'claude',
      config: { launchId, title },
    })
    store.markStarted(grantId)
    markGrantsBotParent(targetParentSessionId, [launchId], bot.id)
    notifyCollaborationMailboxChanged(targetParentSessionId)
    notifyCollaborationMailboxChanged(sessionId)
    notifyCollaborationSessionsChanged()
  }
  saveBotSessionRole(getDb(), {
    sessionId,
    botId: bot.id,
    role: 'work',
    supervisingParentSessionId: targetParentSessionId,
    createdAt: new Date().toISOString(),
  })
  notifySessionList(projectPathOfSession(sessionId))
  notifyBotList()
  getBotWorkRequests()?.rescan(sessionId)
  if (previousControl !== 'bot' || previousParentSessionId !== targetParentSessionId) {
    controlChangeListener?.({
      botId: bot.id,
      sessionId,
      previousController: previousControl === 'user' ? 'user' : 'bot',
      newController: 'bot',
      previousParentSessionId,
      newParentSessionId: targetParentSessionId,
      reason: 'handback',
    })
  }
  const contextNote = messageId ? ` (starting from reply ${messageId})` : ''
  const notice = `The user handed control of work session "${title}" (${sessionId}) back to you${contextNote}. Resume managing this session.`
  try {
    await bots.forwardToBot(bot.id, notice, { sessionId: targetParentSessionId })
  } catch (err) {
    log.warn('[bots] failed to notify bot %s of work session handback %s: %s', bot.id, sessionId, String(err))
  }
  return { botControl: 'bot' }
}
