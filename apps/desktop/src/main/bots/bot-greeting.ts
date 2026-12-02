import { botGreetingPrompt } from '@superone/shared/bot'
import type { BotRow } from '../db/db-bots'
import log from '../logger'
import { runHostReaction } from '../session/control-context'
import type { SessionManager } from '../session/types'
import { botNodeId } from './bot-node'
import type { BotService } from './bot-service'

export async function triggerBotBirthGreeting(
  deps: {
    bots: Pick<BotService, 'isEnabled' | 'ensureHomeThread' | 'canRun'>
    sessions: Pick<SessionManager, 'getSession' | 'resumeSession'>
  },
  row: BotRow,
): Promise<void> {
  if (!deps.bots.isEnabled() || !row.spec || !deps.bots.canRun(row) || botNodeId(row)) return
  try {
    const { sessionId } = deps.bots.ensureHomeThread(row.id)
    const session = deps.sessions.getSession(sessionId) ?? deps.sessions.resumeSession(sessionId, { passive: true })
    if (session.snapshot.messages.length > 0 || session.isStreaming()) return
    await runHostReaction(() => session.admitTaskNotification(
      botGreetingPrompt(row.spec!, row.isMain),
      { clientMessageId: `bot-birth-${row.id}` },
    ))
  } catch (err) {
    log.warn('[bots] birth greeting failed for %s: %s', row.id, err instanceof Error ? err.message : String(err))
  }
}
