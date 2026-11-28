/**
 * Reloading a bot's own tools (docs/features/bots.md §A bot's own tools). When
 * a turn of a bot's session ends, the host compares the bot's tool files with
 * what the session launched with. On a change it rebuilds the runtime (Claude
 * restarts and resumes — its `reloadMcpServers` is a no-op for external
 * servers; the others restart too), leaves a compact row in the thread, and
 * sends the bot a short host turn saying what is now available. A server the
 * bot adds to its own home is gated by its permission mode, not a prompt.
 */

import type { AgentEvent, HarnessId } from '@superone/shared/agent-types'
import log from '../logger'
import { runHostReaction } from '../session/control-context'
import type { SessionManager } from '../session/types'
import { buildBotNoticeMessage } from './bot-notice'
import type { BotService } from './bot-service'
import { botToolInventory, botToolsFingerprint, type BotToolInventory } from './bot-tools-scope'

interface Loaded {
  fingerprint: string
  entries: Set<string>
}

function entries(inventory: BotToolInventory): Set<string> {
  return new Set([
    ...inventory.servers.filter((server) => !server.disabled).map((server) => `server:${server.name}`),
    ...inventory.skills.map((skill) => `skill:${skill}`),
    ...inventory.apps.map((app) => `app:${app}`),
  ])
}

export function reloadTurnText(added: string[], removed: string[], available: Set<string>): string {
  const list = (items: Iterable<string>) => [...items].join(', ') || 'none'
  return [
    '<superone-tools-reloaded>',
    `Your own tools changed and were reloaded for your next turn. Added: ${list(added)}. Removed: ${list(removed)}.`,
    `Now available from your home: ${list(available)}. If a server you added does not show up, check its command and try again.`,
    '</superone-tools-reloaded>',
  ].join('\n')
}

export class BotToolsReloader {
  private readonly loaded = new Map<string, Loaded>()

  constructor(private readonly deps: { bots: BotService; sessions: Pick<SessionManager, 'getSession'> }) {}

  /** At a bot session's create or resume: what it launches with. */
  recordLaunch(sessionId: string, home: string, harnessId: HarnessId): void {
    this.loaded.set(sessionId, { fingerprint: botToolsFingerprint(home, harnessId), entries: entries(botToolInventory(home, harnessId)) })
  }

  forget(sessionId: string): void {
    this.loaded.delete(sessionId)
  }

  /** Turn end of a bot's session: reload when its tool files changed since launch. */
  observe(sessionId: string, event: AgentEvent): void {
    if (event.type !== 'status_change' || event.status !== 'idle') return
    const before = this.loaded.get(sessionId)
    if (!before) return
    const owner = this.deps.bots.sessionBot(sessionId)
    if (!owner || owner.review || !owner.bot.spec || !owner.bot.homePath) return
    const home = owner.bot.homePath
    const harnessId = owner.bot.spec.runtime.harnessId
    const fingerprint = botToolsFingerprint(home, harnessId)
    if (fingerprint === before.fingerprint) return
    const now = entries(botToolInventory(home, harnessId))
    const added = [...now].filter((entry) => !before.entries.has(entry))
    const removed = [...before.entries].filter((entry) => !now.has(entry))
    this.loaded.set(sessionId, { fingerprint, entries: now })
    const session = this.deps.sessions.getSession(sessionId)
    if (!session) return
    log.info('[bots] tools of %s changed (+%d −%d); reloading %s', owner.bot.id, added.length, removed.length, sessionId)
    session.markNeedsRebuild()
    session.appendTranscriptMessage(buildBotNoticeMessage({ kind: 'tools', botId: owner.bot.id, added, removed }, 'Tools reloaded'))
    // Tell the bot what it can use now; the turn starts on the rebuilt runtime.
    void runHostReaction(() => session.admitTaskNotification(reloadTurnText(added, removed, now), { clientMessageId: `bot-tools-${sessionId}-${Date.now()}` }))
      .catch((err) => log.warn('[bots] tools reload turn for %s failed: %s', sessionId, String(err)))
  }
}
