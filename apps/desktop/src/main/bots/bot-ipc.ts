import type { IpcMain } from 'electron'
import { BOT_CHANNELS } from '@superone/shared/bot-management'
import { parseBotSpec } from '@superone/shared/bot'
import type { BotFileRef } from '@superone/shared/bot-management'
import { getBotService, type BotService } from './bot-service'
import { botFilePath, botFilesView, readBotFile, writeBotFile } from './bot-files'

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
  ipc.handle(BOT_CHANNELS.routines, async (_event, botId: string) => {
    service()
    const [{ listAutomationsForBot }, { formatScheduleSummary }] = await Promise.all([import('../db-automations'), import('../mcp/automation-tools')])
    return listAutomationsForBot(botId).map((automation) => ({
      id: automation.id,
      name: automation.name,
      scheduleSummary: formatScheduleSummary(automation.schedule),
      runTarget: automation.runTarget ?? 'isolated',
      enabled: automation.enabled,
      ...(automation.lastRunStatus ? { lastRunStatus: automation.lastRunStatus } : {}),
      ...(automation.lastRunAt ? { lastRunAt: automation.lastRunAt } : {}),
      ...(automation.nextRunAt ? { nextRunAt: automation.nextRunAt } : {}),
      ...(automation.failureCount ? { failureCount: automation.failureCount } : {}),
    }))
  })
  ipc.handle(BOT_CHANNELS.setRoutineEnabled, async (_event, automationId: string, enabled: boolean) => {
    service()
    const [{ getAutomation, updateAutomation }, { notifyAutomationsListChanged }] = await Promise.all([import('../db-automations'), import('../automation-service')])
    const automation = getAutomation(automationId)
    if (!automation?.botId) throw new Error(`Not a bot routine: ${automationId}`)
    updateAutomation(automationId, { enabled: enabled === true })
    notifyAutomationsListChanged(automation.projectPath)
  })
  ipc.handle(BOT_CHANNELS.tools, async (_event, botId: string) => {
    const bots = service()
    const summary = bots.get(botId)
    if (!summary) throw new Error(`Bot not found: ${botId}`)
    const { botToolInventory } = await import('./bot-tools-scope')
    return botToolInventory(summary.homePath, summary.harnessId)
  })
  ipc.handle(BOT_CHANNELS.checkouts, async (_event, botId: string) => {
    service()
    const [{ getBotRow }, { listBotCheckoutPaths }] = await Promise.all([import('../db-bots'), import('./bot-checkouts')])
    const bot = getBotRow(botId)
    return bot ? listBotCheckoutPaths(bot) : []
  })
  ipc.handle(BOT_CHANNELS.files, (_event, botId: string) => {
    const bots = service()
    return botFilesView(bots.homePath(botId), bots.superoneHome())
  })
  ipc.handle(BOT_CHANNELS.readFile, (_event, botId: string, file: BotFileRef) => {
    const bots = service()
    return readBotFile(botFilePath(bots.homePath(botId), bots.superoneHome(), file))
  })
  ipc.handle(BOT_CHANNELS.writeFile, (_event, botId: string, file: BotFileRef, text: string) => {
    const bots = service()
    if (typeof text !== 'string') throw new Error('text must be a string')
    writeBotFile(botFilePath(bots.homePath(botId), bots.superoneHome(), file), text)
  })
}

export function unregisterBotIpc(ipc: Pick<IpcMain, 'removeHandler'>): void {
  for (const [key, channel] of Object.entries(BOT_CHANNELS)) if (key !== 'changed') ipc.removeHandler(channel)
}
