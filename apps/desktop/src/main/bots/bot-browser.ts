/**
 * A bot's browser (docs/features/bots.md §Its own browser). Every session of
 * a bot, on this machine, on a paired node or in a sandbox, browses in one
 * built-in browser profile: the bot's own, with none of the user's sign-ins,
 * unless the user gave the bot one of theirs (`bots/bot-access.ts`). It
 * reaches the user's own Chrome only when the user allowed that too.
 */

import { botBrowserProfileId } from '@superone/shared/bot'
import type { BrowserProfile } from '@superone/shared/agent-types'
import { listAgentBrowserProfiles, resolveProfileForAgent } from '../browser/browser-profile-policy'
import type { BotRow } from '../db/db-bots'
import type { BrowserSessionPolicy } from '../browser/browser-automation-bridge'
import { botAccess, type BotAccess } from './bot-access'
import { botCaller as browserCaller } from './bot-caller'
import { _resetNodeBotSessionsForTests } from './bot-node'

/** The bot whose session is calling a browser tool, wherever that session runs; null for anyone else's. */
export { botCaller as browserCaller, type BotCaller as BrowserCaller } from './bot-caller'

/** The one profile the bot's sessions browse in: the user's that it was given, or its own. */
function botProfile(bot: BotRow, access: BotAccess = botAccess(bot)): BrowserProfile {
  return access.browserProfile
    // Given to this bot by name, whether or not agents at large share it.
    ? { ...access.browserProfile, shareWithAgent: true }
    : { id: botBrowserProfileId(bot.id), name: bot.name, shareWithAgent: true }
}

/**
 * The profile a session's new tab or download uses. A bot's session gets the
 * bot's one profile and no other: naming another is refused, not ignored, so
 * the bot learns it has no such sign-ins.
 */
export async function resolveBrowserProfile(sessionId: string, requested?: string | null): Promise<BrowserProfile> {
  const caller = await browserCaller(sessionId)
  if (!caller) return resolveProfileForAgent(requested)
  const access = botAccess(caller.bot)
  const profile = botProfile(caller.bot, access)
  const needle = requested?.trim()
  if (needle && needle !== profile.id && needle.toLowerCase() !== profile.name.toLowerCase()) {
    const where = access.browserProfile ? `the profile "${profile.name}" the user gave it` : 'a profile of its own'
    throw new Error(`${caller.bot.name} browses in ${where}; "${needle}" is not available to it. Omit profile. Only the user can give it another, in its Bot Info tab.`)
  }
  return profile
}

/** The profiles a session may name: a bot's session sees its one profile only. */
export async function listBrowserProfiles(sessionId: string): Promise<Array<{ id: string; name: string; isDefault: boolean }>> {
  const caller = await browserCaller(sessionId)
  if (!caller) return listAgentBrowserProfiles()
  const profile = botProfile(caller.bot)
  return [{ id: profile.id, name: profile.name, isDefault: true }]
}

/**
 * What the browser holds a session to. A bot's session lives in the bot's one
 * profile: it opens its tabs there and sees no tab outside it, so a page the
 * user opened from the bot's chat in another profile is not the bot's to
 * drive. It drives the user's own Chrome through the extension, where the
 * user's sign-ins are, only when the user allowed that for this bot, and
 * never from a node or a sandbox: a bot's session there that names this
 * machine's bot is no more trusted than the node that says so.
 */
export async function browserSessionPolicy(sessionId: string): Promise<BrowserSessionPolicy | null> {
  const caller = await browserCaller(sessionId)
  if (!caller) return null
  const access = botAccess(caller.bot)
  return { profileId: botProfile(caller.bot, access).id, userChrome: !caller.node && access.userChrome }
}

export async function mayUseUserChrome(sessionId: string): Promise<boolean> {
  return (await browserSessionPolicy(sessionId))?.userChrome !== false
}

export function _resetBotBrowserForTests(): void {
  _resetNodeBotSessionsForTests()
}
