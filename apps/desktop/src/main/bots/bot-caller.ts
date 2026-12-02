/**
 * Whose session is calling a tool that reaches this machine (the browser, the
 * computer, a device): a bot's, and from where. A session on this machine is
 * found by its owner; one that arrives through a node's host action by the
 * node it runs on.
 */

import { getBotRow, listBotSandboxRows, type BotRow } from '../db/db-bots'
import { currentHostActionConnection } from '../mcp/artifact-registry'
import { nodeBotSession } from './bot-node'
import { getBotService } from './bot-service'

export interface BotCaller {
  bot: BotRow
  /** The session runs on a node (a paired machine or a sandbox), not on this machine. */
  node: boolean
}

/**
 * The bot whose session on the node behind `connectionId` this is; null for
 * anyone else's. Throws when the node cannot be asked.
 */
export async function nodeSessionBot(connectionId: string, sessionId: string): Promise<BotRow | null> {
  const { getEnvironmentHost } = await import('../environment/environment-host')
  const environmentId = getEnvironmentHost().environmentIdOf(connectionId)
  if (!environmentId) return null
  // A sandbox is one bot's whole node: every session in it is that bot's, the routine runs its scheduler starts included.
  const sandbox = listBotSandboxRows().find((row) => row.environmentId === environmentId)
  if (sandbox) return getBotRow(sandbox.botId)
  // A session the bot left behind on a node it moved from is still the bot's, not the user's.
  // A node that does not answer leaves the question open: the call fails rather than pass as the user's session.
  const owner = await nodeBotSession(environmentId, sessionId).catch((err: unknown) => {
    throw new Error(`Could not ask the node whose session this is (${err instanceof Error ? err.message : String(err)}). Try again.`)
  })
  return owner?.bot ?? null
}

/** The bot whose session on this machine `sessionId` is; null for anyone else's. Never asks a node. */
export function localBotOf(sessionId: string): BotRow | null {
  const bots = getBotService()
  return bots?.isEnabled() ? bots.sessionBot(sessionId)?.bot ?? null : null
}

/**
 * The bot whose session is calling, wherever that session runs; null for
 * anyone else's. Throws when a node cannot be asked: the caller then refuses
 * rather than treat the session as the user's.
 */
export async function botCaller(sessionId: string): Promise<BotCaller | null> {
  const bots = getBotService()
  if (!bots?.isEnabled()) return null
  const connectionId = currentHostActionConnection()
  if (!connectionId) {
    const bot = localBotOf(sessionId)
    return bot ? { bot, node: false } : null
  }
  const bot = await nodeSessionBot(connectionId, sessionId)
  return bot ? { bot, node: true } : null
}
