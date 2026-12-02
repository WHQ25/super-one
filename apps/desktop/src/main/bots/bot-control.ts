/**
 * A bot's reach onto this computer and the devices attached to it
 * (docs/features/bots.md §What a bot may reach of the user's).
 *
 * A bot operates its own computer. On this machine it operates an app only
 * once the user allowed that app for that bot; the apps the user always allows
 * for their own chats, and the allow-all switch, are not the bot's. A bot on
 * another computer or in a sandbox does not operate this one at all. A device
 * is handed to a bot the user gave it to: a bot here may ask in its chat, a
 * bot elsewhere uses only devices the user added beforehand.
 */

import type { BotAccessChange, BotAccessDevice } from '@superone/shared/bot-management'
import type { ComputerUseGrantOwner, ComputerUseGrantScopes } from '../computer-use/grant-owner'
import type { DeviceGrantsPort, DeviceGrantSubject } from '../device-agent/device-grants'
import type { BotRow } from '../db/db-bots'
import { botComputerApps, botDevices, botRunsHere, grantBotComputerApp, grantBotDevice, setBotAccess } from './bot-access'
import { botCaller, localBotOf } from './bot-caller'

function computerOwner(bot: BotRow, thisApp: () => string | null): ComputerUseGrantOwner {
  return {
    id: bot.id,
    name: bot.name,
    apps: () => botComputerApps(bot),
    allow: (app) => grantBotComputerApp(bot, app),
    // Its own settings, the grants in this file included, are the user's to change: no bot is let into the app that holds them.
    never: (bundleId) => (bundleId === thisApp()
      ? `${bot.name} cannot operate SuperOne itself: what a bot may reach is set there by the user.`
      : null),
  }
}

/** `thisApp`: the bundle id this app runs under, which no bot is let into. */
export function botComputerScopes(thisApp: () => string | null): ComputerUseGrantScopes {
  return {
    owner(sessionId) {
      const bot = localBotOf(sessionId)
      return bot ? computerOwner(bot, thisApp) : null
    },
    async refusal(sessionId) {
      const caller = await botCaller(sessionId)
      if (!caller || (!caller.node && botRunsHere(caller.bot))) return null
      return `${caller.bot.name} runs on another computer and cannot operate this one. A bot operates apps only on the machine it runs on.`
    },
  }
}

function deviceLabel(device: DeviceGrantSubject): string {
  return device.platformVersion ? `${device.name} (${device.platformVersion})` : device.name
}

/** The grants a session's device requests go by: the bot's own when the session is a bot's, null for anyone else's. */
export async function botDeviceGrants(sessionId: string): Promise<DeviceGrantsPort | null> {
  const caller = await botCaller(sessionId)
  if (!caller) return null
  const { bot } = caller
  // A request is answered in a chat on this machine; a bot elsewhere has none here to ask in.
  const asks = !caller.node && botRunsHere(bot)
  return {
    isGranted: (deviceId) => botDevices(bot).some((device) => device.deviceId === deviceId),
    grant: (device) => grantBotDevice(bot, { deviceId: device.id, name: deviceLabel(device) }),
    owner: {
      id: bot.id,
      name: bot.name,
      ...(asks ? {} : {
        ungranted: (device: DeviceGrantSubject) => `${bot.name} has not been given ${device.name}. It runs on another computer, so it cannot ask for a device here: `
          + `the user adds the device under Access in ${bot.name}'s Bot Info tab. Tell them which device you need and why, and do not retry until they have.`,
      }),
    },
  }
}

/** The devices on this machine a bot can be given. */
export async function grantableDevices(): Promise<BotAccessDevice[]> {
  const { listGrantableDevices } = await import('../device-agent')
  return (await listGrantableDevices()).map((device) => ({ deviceId: device.id, name: deviceLabel(device) }))
}

/**
 * The user's choice in the Bot Info tab, and what follows from taking
 * something back: the bot's live sessions lose it now, not at their end.
 */
export async function changeBotAccess(bot: BotRow, change: BotAccessChange): Promise<void> {
  setBotAccess(bot, change, change.kind === 'device' && change.allowed === true ? await grantableDevices() : [])
  if (change.kind === 'computer-app') {
    const { revokeComputerUseApp } = await import('../computer-use/tools')
    revokeComputerUseApp(bot.id, change.bundleId)
  }
  if (change.kind === 'device' && change.allowed !== true) {
    const { releaseDeviceFromOwner } = await import('../device-agent')
    await releaseDeviceFromOwner(bot.id, change.deviceId).catch(() => {})
  }
}
