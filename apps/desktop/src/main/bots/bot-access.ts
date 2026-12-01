/**
 * What of the user's a bot may reach (docs/features/bots.md §What a bot may
 * reach of the user's). A bot starts with nothing of the user's: a browser
 * profile of its own and no way into the user's Chrome. The user grants more
 * per bot in the bot's Bot Info tab, and only there: no tool of any bot
 * reaches these setters, and a grant is no part of a bot's definition, so an
 * export carries none and an import starts without any.
 *
 * `botAccess` is the one reading of the grants. What the panel shows and what
 * the browser enforces both come from it, per call, so a grant that no longer
 * holds (its profile deleted, the bot moved off this machine) shows as gone
 * and a revoke holds from the next call.
 */

import type { BrowserProfile } from '@superone/shared/agent-types'
import { isBotBrowserProfileId } from '@superone/shared/bot'
import type { BotAccessChange, BotAccessView } from '@superone/shared/bot-management'
import { listUserBrowserProfiles } from '../browser/browser-profile-policy'
import { botGrants, clearBotGrants, setBotGrant, type BotRow } from '../db-bots'

const BROWSER_PROFILE = 'browser-profile'
const USER_CHROME = 'user-chrome'

function failed(message: string): Error {
  return Object.assign(new Error(message), { code: 'failed_precondition' })
}

/** The user's own Chrome holds the user's sign-ins on this machine: only a bot that runs here can be let into it. */
function runsHere(bot: BotRow): boolean {
  return bot.spec?.computer.kind === 'host'
}

export interface BotAccess {
  /** The profile of the user's the bot browses in, when the user gave it one that still exists. */
  browserProfile: BrowserProfile | null
  userChrome: boolean
}

export function botAccess(bot: BotRow): BotAccess {
  const granted = botGrants(bot.id, BROWSER_PROFILE)[0]
  return {
    browserProfile: (granted && listUserBrowserProfiles().find((profile) => profile.id === granted)) || null,
    userChrome: runsHere(bot) && botGrants(bot.id, USER_CHROME).length > 0,
  }
}

/** What the Bot Info tab shows: the grants in force and what can be granted. */
export function botAccessView(bot: BotRow): BotAccessView {
  const access = botAccess(bot)
  return {
    ...(access.browserProfile ? { browserProfileId: access.browserProfile.id } : {}),
    browserProfiles: listUserBrowserProfiles().map((profile) => ({ id: profile.id, name: profile.name })),
    userChrome: access.userChrome,
    userChromeAvailable: runsHere(bot),
  }
}

/** The user's choice in the Bot Info tab. Anything else that reaches here is refused. */
export function setBotAccess(bot: BotRow, change: BotAccessChange): void {
  if (change?.kind === 'browser-profile') {
    const profileId = typeof change.profileId === 'string' ? change.profileId : null
    if (profileId !== null && (isBotBrowserProfileId(profileId) || !listUserBrowserProfiles().some((profile) => profile.id === profileId))) {
      throw failed('That browser profile is not one of yours.')
    }
    clearBotGrants(bot.id, BROWSER_PROFILE)
    if (profileId !== null) setBotGrant(bot.id, BROWSER_PROFILE, profileId, true)
    return
  }
  if (change?.kind === 'user-chrome') {
    if (change.allowed === true && !runsHere(bot)) throw failed(`${bot.name} runs on another computer: only a bot on this machine can use your Chrome.`)
    setBotGrant(bot.id, USER_CHROME, '', change.allowed === true)
    return
  }
  throw Object.assign(new Error('Unknown access change.'), { code: 'invalid_argument' })
}

/** The bot left this machine: a grant that only holds here goes, so it does not come back with a later move. */
export function clearHostOnlyAccess(botId: string): void {
  clearBotGrants(botId, USER_CHROME)
}
