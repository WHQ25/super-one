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
import type { BotAccessChange, BotAccessDevice, BotAccessView } from '@superone/shared/bot-management'
import { listUserBrowserProfiles } from '../browser/browser-profile-policy'
import { botGrantRows, botGrants, clearBotGrants, setBotGrant, type BotRow } from '../db-bots'

const BROWSER_PROFILE = 'browser-profile'
const USER_CHROME = 'user-chrome'
const COMPUTER_APP = 'computer-app'
const DEVICE = 'device'

function failed(message: string): Error {
  return Object.assign(new Error(message), { code: 'failed_precondition' })
}

/** What is the user's on this machine alone (their Chrome, the apps on this computer) is only for a bot that runs here. */
export function botRunsHere(bot: BotRow): boolean {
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
    userChrome: botRunsHere(bot) && botGrants(bot.id, USER_CHROME).length > 0,
  }
}

/**
 * The apps on this computer the bot may operate without asking: its own list,
 * not the user's. None for a bot that does not run here, which never operates
 * this computer.
 */
export function botComputerApps(bot: BotRow): Array<{ bundleId: string; app: string }> {
  return botRunsHere(bot) ? botGrantRows(bot.id, COMPUTER_APP).map((row) => ({ bundleId: row.target, app: row.label })) : []
}

/** The user answered "always allow" to this bot's request for an app. */
export function grantBotComputerApp(bot: BotRow, app: { bundleId: string; app: string }): void {
  if (botRunsHere(bot) && app.bundleId) setBotGrant(bot.id, COMPUTER_APP, app.bundleId, true, app.app || app.bundleId)
}

/** The devices the bot may take control of without asking, wherever it runs. */
export function botDevices(bot: BotRow): BotAccessDevice[] {
  return botGrantRows(bot.id, DEVICE).map((row) => ({ deviceId: row.target, name: row.label }))
}

export function grantBotDevice(bot: BotRow, device: BotAccessDevice): void {
  if (device.deviceId) setBotGrant(bot.id, DEVICE, device.deviceId, true, device.name || device.deviceId)
}

/** What the Bot Info tab shows: the grants in force and what can be granted. */
export function botAccessView(bot: BotRow): BotAccessView {
  const access = botAccess(bot)
  return {
    ...(access.browserProfile ? { browserProfileId: access.browserProfile.id } : {}),
    browserProfiles: listUserBrowserProfiles().map((profile) => ({ id: profile.id, name: profile.name })),
    userChrome: access.userChrome,
    userChromeAvailable: botRunsHere(bot),
    computerApps: botComputerApps(bot),
    computerAvailable: botRunsHere(bot),
    devices: botDevices(bot),
    deviceAsks: botRunsHere(bot),
  }
}

/**
 * The user's choice in the Bot Info tab. Anything else that reaches here is
 * refused. `onThisMachine`: the devices on this machine now, which a device
 * being given is checked against and named from.
 */
export function setBotAccess(bot: BotRow, change: BotAccessChange, onThisMachine: BotAccessDevice[] = []): void {
  if (change?.kind === 'computer-app') {
    // Given only by the user's answer to the bot's own request, where the app is named by the system; here it is taken back.
    if (change.allowed !== false) throw failed('An app is allowed from the bot\'s request in its chat.')
    setBotGrant(bot.id, COMPUTER_APP, String(change.bundleId ?? ''), false)
    return
  }
  if (change?.kind === 'device') {
    const deviceId = typeof change.deviceId === 'string' ? change.deviceId : ''
    if (change.allowed !== true) {
      setBotGrant(bot.id, DEVICE, deviceId, false)
      return
    }
    const device = onThisMachine.find((item) => item.deviceId === deviceId)
    if (!device) throw failed('That device is not on this machine now.')
    grantBotDevice(bot, device)
    return
  }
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
    if (change.allowed === true && !botRunsHere(bot)) throw failed(`${bot.name} runs on another computer: only a bot on this machine can use your Chrome.`)
    setBotGrant(bot.id, USER_CHROME, '', change.allowed === true)
    return
  }
  throw Object.assign(new Error('Unknown access change.'), { code: 'invalid_argument' })
}

/** The bot left this machine: a grant that only holds here goes, so it does not come back with a later move. Its devices stay: those it may use from anywhere. */
export function clearHostOnlyAccess(botId: string): void {
  clearBotGrants(botId, USER_CHROME)
  clearBotGrants(botId, COMPUTER_APP)
}
