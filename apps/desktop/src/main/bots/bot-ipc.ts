import type { IpcMain } from 'electron'
import { BOT_CHANNELS } from '@superone/shared/bot-management'
import { parseBotSpec } from '@superone/shared/bot'
import { getBotService, type BotService } from './bot-service'

function service(): BotService {
  const bots = getBotService()
  if (!bots) throw new Error('Bots are not ready yet.')
  bots.assertEnabled()
  return bots
}

/** Registered through windowControlIpc: authenticated desktop UI only. */
export function registerBotIpc(ipc: Pick<IpcMain, 'handle'>): void {
  ipc.handle(BOT_CHANNELS.list, () => {
    const bots = getBotService()
    return bots?.isEnabled() ? bots.list() : []
  })
  ipc.handle(BOT_CHANNELS.openHome, (_event, botId: string) => service().ensureHomeThread(botId))
  ipc.handle(BOT_CHANNELS.rotateHome, (_event, botId: string) => service().rotateHome(botId))
  ipc.handle(BOT_CHANNELS.update, (_event, input: { id: string; spec: unknown }) => {
    const parsed = parseBotSpec(input?.spec)
    if (!parsed.ok) throw new Error(parsed.error)
    const bots = service()
    bots.update(input.id, parsed.value)
    return bots.get(input.id)
  })
  ipc.handle(BOT_CHANNELS.delete, (_event, botId: string) => service().delete(botId))
  ipc.handle(BOT_CHANNELS.setPaused, (_event, botId: string, paused: boolean) => service().setPaused(botId, paused === true))
  ipc.handle(BOT_CHANNELS.setReviewEnabled, (_event, botId: string, enabled: boolean) => service().setReviewEnabled(botId, enabled === true))
}

export function unregisterBotIpc(ipc: Pick<IpcMain, 'removeHandler'>): void {
  for (const [key, channel] of Object.entries(BOT_CHANNELS)) if (key !== 'changed') ipc.removeHandler(channel)
}
