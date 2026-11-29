/**
 * Reloading a bot's own tools (docs/features/bots.md §A bot's own tools). When
 * a turn of a bot's session ends, the host compares the bot's tool files with
 * what the session launched with. When only its servers changed and the
 * harness reloads servers live (`mcpServersHotReload`), the live runtime
 * reloads them; otherwise, or when that fails, the runtime is rebuilt (Claude
 * and Codex restart and resume). Either way the host leaves a compact row in
 * the thread and sends the bot a short host turn saying what is now
 * available. A server the bot adds to its own home is gated by its permission
 * mode, not a prompt.
 */

import type { AgentEvent, HarnessId } from '@superone/shared/agent-types'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import log from '../logger'
import { runHostReaction } from '../session/control-context'
import type { SessionManager } from '../session/types'
import { buildBotNoticeMessage } from '@superone/shared/bot'
import type { BotService } from './bot-service'
import { botToolInventory, botToolsFingerprints, type BotToolInventory } from './bot-tools-scope'

interface Loaded {
  fingerprint: { servers: string; other: string }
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

  /** Live reload where the harness has one and only servers changed; otherwise, or on failure, a rebuild. */
  private async reload(session: NonNullable<ReturnType<SessionManager['getSession']>>, harnessId: HarnessId, serversOnly: boolean): Promise<'live' | 'rebuild'> {
    if (serversOnly && HARNESS_CAPABILITIES[harnessId]?.mcpServersHotReload) {
      try {
        await runHostReaction(() => session.reloadMcpServers())
        return 'live'
      } catch (err) {
        log.warn('[bots] live tool reload of %s failed; rebuilding: %s', session.id, String(err))
      }
    }
    session.markNeedsRebuild()
    return 'rebuild'
  }

  /** At a bot session's create or resume: what it launches with. */
  recordLaunch(sessionId: string, home: string, harnessId: HarnessId): void {
    this.loaded.set(sessionId, { fingerprint: botToolsFingerprints(home, harnessId), entries: entries(botToolInventory(home, harnessId)) })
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
    const fingerprint = botToolsFingerprints(home, harnessId)
    if (fingerprint.servers === before.fingerprint.servers && fingerprint.other === before.fingerprint.other) return
    const now = entries(botToolInventory(home, harnessId))
    const added = [...now].filter((entry) => !before.entries.has(entry))
    const removed = [...before.entries].filter((entry) => !now.has(entry))
    this.loaded.set(sessionId, { fingerprint, entries: now })
    const session = this.deps.sessions.getSession(sessionId)
    if (!session) return
    const serversOnly = fingerprint.other === before.fingerprint.other
    void this.reload(session, harnessId, serversOnly).then((how) => {
      log.info('[bots] tools of %s changed (+%d −%d); %s reload of %s', owner.bot.id, added.length, removed.length, how, sessionId)
      session.appendTranscriptMessage(buildBotNoticeMessage({ kind: 'tools', botId: owner.bot.id, added, removed }, 'Tools reloaded'))
      // Tell the bot what it can use now; a rebuilt runtime starts with this turn.
      return runHostReaction(() => session.admitTaskNotification(reloadTurnText(added, removed, now), { clientMessageId: `bot-tools-${sessionId}-${Date.now()}` }))
    }).catch((err) => log.warn('[bots] tools reload turn for %s failed: %s', sessionId, String(err)))
  }
}
