/**
 * What a background run leaves behind (docs/features/bots.md §Working
 * unattended): a result card in the Home Thread, visible to the user and not
 * in the model's context, and a digest the next Home Thread turn carries as
 * data. The bot is not woken just to read a result.
 */

import { botDigestBlock, buildBotNoticeMessage } from '@superone/shared/bot'
import { incrementBotUnread, insertBotDigest, takeBotDigests, type BotRow } from '../db/db-bots'
import { notifyBotList } from '../session/session-list-watch'
import type { SessionManager } from '../session/types'
import type { BotService } from './bot-service'

export interface RunResult {
  bot: BotRow
  automationId: string
  name: string
  status: 'completed' | 'error'
  runSessionId: string
  summary: string
}

/** Card in the current Home Thread (+1 unread) and a pending digest. */
export function postRunResult(deps: { sessions: Pick<SessionManager, 'getSession' | 'resumeSession'>; bots: BotService }, result: RunResult): void {
  const home = deps.bots.ensureHomeThread(result.bot.id).sessionId
  const session = deps.sessions.getSession(home) ?? deps.sessions.resumeSession(home, { passive: true })
  session.appendTranscriptMessage(buildBotNoticeMessage(
    { kind: 'result', botId: result.bot.id, automationId: result.automationId, name: result.name, status: result.status, runSessionId: result.runSessionId, summary: result.summary },
    `${result.name}: ${result.summary}`,
  ))
  if (incrementBotUnread(home)) notifyBotList()
  insertBotDigest({ botId: result.bot.id, automationId: result.automationId, runSessionId: result.runSessionId, status: result.status, summary: `${result.name}: ${result.summary}` })
}

/** The digests the next Home Thread turn carries, marked delivered. */
export function takeDigestContext(botId: string): string | undefined {
  return botDigestBlock(takeBotDigests(botId).map((digest) => ({ status: digest.status, summary: digest.summary, runSessionId: digest.runSessionId })))
}
