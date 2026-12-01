/**
 * A bot's own browser (docs/features/bots.md §Its own browser). Every session
 * of a bot, on this machine, on a paired node or in a sandbox, browses in a
 * built-in browser profile that is the bot's alone: the user's sign-ins are
 * not in it, and what the bot signs in to stays with the bot.
 */

import { botBrowserProfileId } from '@superone/shared/bot'
import type { BrowserProfile } from '@superone/shared/agent-types'
import { listAgentBrowserProfiles, resolveProfileForAgent } from '../browser/browser-profile-policy'
import { getBotRow, listBotSandboxRows, type BotRow } from '../db-bots'
import { currentHostActionConnection } from '../mcp/artifact-registry'
import type { BrowserSessionPolicy } from '../browser/browser-automation-bridge'
import { _resetNodeBotSessionsForTests, nodeBotSession } from './bot-node'
import { getBotService } from './bot-service'

export interface BrowserCaller {
  bot: BotRow
  /** The session runs on a node (a paired machine or a sandbox), not on this machine. */
  node: boolean
}

async function nodeSessionBot(connectionId: string, sessionId: string): Promise<BotRow | null> {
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

/** The bot whose session is calling a browser tool, wherever that session runs; null for anyone else's. */
export async function browserCaller(sessionId: string): Promise<BrowserCaller | null> {
  const bots = getBotService()
  if (!bots?.isEnabled()) return null
  const connectionId = currentHostActionConnection()
  if (!connectionId) {
    const owner = bots.sessionBot(sessionId)
    return owner ? { bot: owner.bot, node: false } : null
  }
  const bot = await nodeSessionBot(connectionId, sessionId)
  return bot ? { bot, node: true } : null
}

function botProfile(bot: BotRow): BrowserProfile {
  return { id: botBrowserProfileId(bot.id), name: bot.name, shareWithAgent: true }
}

/**
 * The profile a session's new tab or download uses. A bot's session gets the
 * bot's own and no other: naming one of the user's is refused, not ignored,
 * so the bot learns it has no such sign-ins.
 */
export async function resolveBrowserProfile(sessionId: string, requested?: string | null): Promise<BrowserProfile> {
  const caller = await browserCaller(sessionId)
  if (!caller) return resolveProfileForAgent(requested)
  const own = botProfile(caller.bot)
  const needle = requested?.trim()
  if (needle && needle !== own.id && needle.toLowerCase() !== own.name.toLowerCase()) {
    throw new Error(`${caller.bot.name} browses in a profile of its own; "${needle}" is not available to it. Omit profile.`)
  }
  return own
}

/** The profiles a session may name: a bot's session sees its own only. */
export async function listBrowserProfiles(sessionId: string): Promise<Array<{ id: string; name: string; isDefault: boolean }>> {
  const caller = await browserCaller(sessionId)
  if (!caller) return listAgentBrowserProfiles()
  const own = botProfile(caller.bot)
  return [{ id: own.id, name: own.name, isDefault: true }]
}

/**
 * What the browser holds a session to. A bot's session lives in the bot's
 * profile: it opens its tabs there and sees no tab outside it, so a page the
 * user opened from the bot's chat, in the user's own profile, is not the
 * bot's to drive. On a node or in a sandbox it may not drive the user's own
 * Chrome through the extension either: that browser holds the user's sign-ins.
 */
export async function browserSessionPolicy(sessionId: string): Promise<BrowserSessionPolicy | null> {
  const caller = await browserCaller(sessionId)
  return caller ? { profileId: botBrowserProfileId(caller.bot.id), userChrome: !caller.node } : null
}

export async function mayUseUserChrome(sessionId: string): Promise<boolean> {
  return (await browserSessionPolicy(sessionId))?.userChrome !== false
}

export function _resetBotBrowserForTests(): void {
  _resetNodeBotSessionsForTests()
}
