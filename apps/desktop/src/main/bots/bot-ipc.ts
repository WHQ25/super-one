import type { IpcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import type { RoomPostOptions } from '@superone/shared/bot-rooms'
import { BOT_CHANNELS } from '@superone/shared/bot-management'
import { BOT_HARNESS_IDS, parseBotSpec, type BotConfirmEnvironmentOption } from '@superone/shared/bot'
import { isEnvironment } from '@superone/shared/environment/client-view'
import type { BotAccessChange, BotFileRef, BotImportContents, BotSessionPageQuery, BotToolKind } from '@superone/shared/bot-management'
import { getBotRuntimeHost } from './bot-runtime-host'
import { getBotService, type BotService } from './bot-service'
import { getBotVoiceCoordinator } from './bot-voice'
import { getRoomFloor } from './bot-rooms'
import { botNodeId } from './bot-node'
import { listNodeBotRoutines, setNodeBotRoutineEnabled } from './bot-node-routines'
import type { Automation } from '@superone/shared/agent-types'
import { createRoomRow, listRoomMessages, markRoomRead, updateRoomRow, type RoomRowInput } from '../db/db-bot-rooms'
import { getBotRow, listBotDebugSessions, listBotSessionsPage } from '../db/db-bots'
import { searchBotMessagesAsync } from '../search/search-worker-client'
import { readRoomTurnLimit, ROOM_MEMBERS_MAX, ROOM_MEMBERS_MIN, ROOM_NAME_MAX } from '@superone/shared/bot-rooms'
import { botFilePath, botFilesView, readBotFile, writeBotFile } from './bot-files'
import { getSandboxManager, type SandboxManager } from '../environment/managed-sandbox/sandbox-manager'
import {
  registerBotReactionIpc,
  setBotUserReactionListener,
  type BotUserReactionChange,
  type BotUserReactionListener,
} from './bot-reaction-ipc'
import log from '../logger'

export { setBotUserReactionListener }
export type { BotUserReactionChange, BotUserReactionListener }

export interface RegisterBotIpcOptions {
  onUserReaction?: BotUserReactionListener
}

function service(): BotService {
  const bots = getBotService()
  if (!bots) throw new Error('Bots are not ready yet.')
  bots.assertEnabled()
  return bots
}

function sandboxes(): SandboxManager {
  service()
  const manager = getSandboxManager()
  if (!manager) throw new Error('Sandboxes are not ready yet.')
  return manager
}

function existingBot(botId: string) {
  const bot = getBotRow(botId)
  if (!bot?.spec) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
  return bot
}

function sandboxBot(botId: string) {
  const bot = getBotRow(botId)
  if (!bot?.spec) throw Object.assign(new Error(`Bot not found: ${botId}`), { code: 'not_found' })
  if (bot.spec.computer.kind !== 'sandbox') throw new Error(`${bot.name} does not run in a sandbox.`)
  return bot
}

/** Registered through windowControlIpc: authenticated desktop UI only. */
export function registerBotIpc(ipc: Pick<IpcMain, 'handle'>, options?: RegisterBotIpcOptions): void {
  registerRoomIpc(ipc)
  registerMoveIpc(ipc)
  registerBotReactionIpc(ipc, {
    assertEnabled: () => { service() },
    onUserReaction: options && 'onUserReaction' in options ? options.onUserReaction ?? null : () => {
      getBotRuntimeHost()?.resumeLearning()
    },
  })
  ipc.handle(BOT_CHANNELS.list, () => {
    const bots = getBotService()
    return bots?.isEnabled() ? bots.list() : []
  })
  ipc.handle(BOT_CHANNELS.agentProfiles, async () => {
    service()
    const { listRunnableSessionAgentProfiles } = await import('../session/agent-profiles')
    return listRunnableSessionAgentProfiles().filter((profile) =>
      (BOT_HARNESS_IDS as readonly string[]).includes(profile.harnessId),
    )
  })
  ipc.handle(BOT_CHANNELS.create, async (_event, input: { spec: unknown }) => {
    const bots = service()
    const parsed = parseBotSpec(input?.spec)
    if (!parsed.ok) throw new Error(parsed.error)
    const spec = parsed.value
    const collision = bots.list().find((bot) => bot.name.toLowerCase() === spec.name.toLowerCase())
    if (collision) throw new Error(`A bot named "${collision.name}" already exists.`)
    const [{ resolveCatalogAndEditor }, { validateAgentProfileRuntime }, { HARNESS_CAPABILITIES }] = await Promise.all([
      import('../mcp/bot-tools-catalog'),
      import('@superone/shared/agent-launch-defaults'),
      import('@superone/shared/harness/harness-capabilities'),
    ])
    const resolved = await resolveCatalogAndEditor(spec, {
      name: spec.name,
      description: spec.description,
      ...(spec.runtime.model ? { model: spec.runtime.model } : {}),
      ...(spec.runtime.effort ? { effort: spec.runtime.effort } : {}),
      ...(spec.runtime.permissionMode ? { permissionMode: spec.runtime.permissionMode } : {}),
      ...(spec.runtime.options ? { options: spec.runtime.options } : {}),
    })
    if (!resolved.ok) throw new Error(resolved.error)
    if (resolved.validateCatalog) {
      const { model, effort, options } = spec.runtime
      const errors = validateAgentProfileRuntime(
        { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(options ? { options } : {}) },
        resolved.catalog,
        { id: spec.runtime.harnessId, name: HARNESS_CAPABILITIES[spec.runtime.harnessId]?.displayName ?? spec.runtime.harnessId },
      )
      if (errors.length) throw new Error(errors.join(' '))
    }
    const row = await bots.createReady({ spec })
    return bots.get(row.id)
  })
  ipc.handle(BOT_CHANNELS.openHome, (_event, botId: string) => service().openHome(botId))
  ipc.handle(BOT_CHANNELS.homeOpen, (event, botId: string) => {
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot Home is not ready yet.'), { code: 'failed_precondition' })
    return host.home.openHome(botId, {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: `window:${event.sender.id}`,
      windowId: String(event.sender.id),
    })
  })
  ipc.handle(BOT_CHANNELS.homeAttachment, (event, input) => {
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot Home is not ready yet.'), { code: 'failed_precondition' })
    return host.home.readAttachment(input, {
      principalId: 'desktop:owner', kind: 'desktop_window',
      connectionId: `window:${event.sender.id}`, windowId: String(event.sender.id),
    })
  })
  ipc.handle(BOT_CHANNELS.homeRead, (event, input) => {
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot Home is not ready yet.'), { code: 'failed_precondition' })
    return host.home.readHome(input, {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: `window:${event.sender.id}`,
      windowId: String(event.sender.id),
    }, true)
  })
  ipc.handle(BOT_CHANNELS.homeSubscribe, (event, input) => {
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot Home is not ready yet.'), { code: 'failed_precondition' })
    return host.home.subscribeHome(input, {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: `window:${event.sender.id}`,
      windowId: String(event.sender.id),
    })
  })
  ipc.handle(BOT_CHANNELS.homeSend, async (event, input) => {
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot Home is not ready yet.'), { code: 'failed_precondition' })
    const principal = {
      principalId: 'desktop:owner',
      kind: 'desktop_window' as const,
      connectionId: `window:${event.sender.id}`,
      windowId: String(event.sender.id),
    }
    const result = host.home.sendHome(input, principal)
    if (!result.deduplicated) {
      void host.router.dispatchHomeSend({
        botId: result.request.botId,
        requestId: result.request.requestId,
        invocationId: result.invocation.invocationId,
        principal,
        newContext: input?.newContext === true,
      }).catch((err: unknown) => log.warn('[bots] home dispatch failed: %s', String(err)))
    }
    return result
  })
  ipc.handle(BOT_CHANNELS.homeStageAttachment, (event, input) => {
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot Home is not ready yet.'), { code: 'failed_precondition' })
    return host.home.stageAttachment(input, {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: `window:${event.sender.id}`,
      windowId: String(event.sender.id),
    })
  })
  ipc.handle(BOT_CHANNELS.homeLaunchSuggestion, async (event, input) => {
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot Home is not ready yet.'), { code: 'failed_precondition' })
    const principal = {
      principalId: 'desktop:owner',
      kind: 'desktop_window' as const,
      connectionId: `window:${event.sender.id}`,
      windowId: String(event.sender.id),
    }
    const claimed = host.home.claimSuggestionLaunch(input, principal)
    if (!claimed.deduplicated && claimed.sendResult && !claimed.sendResult.deduplicated) {
      void host.router.dispatchHomeSend({
        botId: claimed.sendResult.request.botId,
        requestId: claimed.sendResult.request.requestId,
        invocationId: claimed.sendResult.invocation.invocationId,
        principal,
        newContext: false,
      }).catch((err: unknown) => log.warn('[bots] suggestion launch dispatch failed: %s', String(err)))
    }
    return {
      launched: true,
      deduplicated: claimed.deduplicated,
      suggestion: claimed.suggestion,
      requestId: claimed.suggestion.launchedRequestId ?? claimed.sendResult?.request.requestId ?? '',
      ...(claimed.sendResult?.entry.entryId ? { entryId: claimed.sendResult.entry.entryId } : {}),
    }
  })
  ipc.handle(BOT_CHANNELS.homeReply, (event, input) => {
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot Home is not ready yet.'), { code: 'failed_precondition' })
    return host.home.replyInteraction(input, {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: `window:${event.sender.id}`,
      windowId: String(event.sender.id),
    })
  })
  ipc.handle(BOT_CHANNELS.homeMarkRead, (event, input) => {
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot Home is not ready yet.'), { code: 'failed_precondition' })
    host.home.markRead(input, {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: `window:${event.sender.id}`,
      windowId: String(event.sender.id),
    })
  })
  ipc.handle(BOT_CHANNELS.homeCancel, (event, input) => {
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot Home is not ready yet.'), { code: 'failed_precondition' })
    return host.home.cancelWork(input, {
      principalId: 'desktop:owner',
      kind: 'desktop_window',
      connectionId: `window:${event.sender.id}`,
      windowId: String(event.sender.id),
    })
  })
  ipc.handle(BOT_CHANNELS.runtimes, (_event, botId: string) => {
    service()
    return getBotRuntimeHost()?.router.listRuntimeCapabilities(botId) ?? []
  })
  ipc.handle(BOT_CHANNELS.behaviors, (_event, botId: string, ref?: { kind: 'default' } | { kind: 'draft' } | { kind: 'revision'; hash: string }) => {
    service()
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot behaviors service is not ready yet.'), { code: 'failed_precondition' })
    return host.behaviors.getView(botId, ref)
  })
  ipc.handle(BOT_CHANNELS.behaviorsSummary, (_event, botId: string) => {
    service()
    const host = getBotRuntimeHost()
    if (!host) return { enabledBehaviors: 0, totalBehaviors: 0, actions: 0, skills: 0, hasError: false }
    return host.behaviors.getSummary(botId)
  })
  ipc.handle(BOT_CHANNELS.savePipeline, (_event, botId: string, pipeline: unknown) => {
    service()
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot behaviors service is not ready yet.'), { code: 'failed_precondition' })
    return host.behaviors.savePipeline(botId, pipeline as Parameters<typeof host.behaviors.savePipeline>[1])
  })
  ipc.handle(BOT_CHANNELS.toggleBehaviorNode, (event, botId: string, eventType: string, behaviorId: string, enabled: boolean) => {
    service()
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot behaviors service is not ready yet.'), { code: 'failed_precondition' })
    return host.behaviors.toggleBehaviorNode(
      botId,
      eventType as Parameters<typeof host.behaviors.toggleBehaviorNode>[1],
      behaviorId,
      Boolean(enabled),
      { hostAuthorized: true, source: 'ui_toggle', sourceRef: `window:${event.sender.id}` },
    )
  })
  ipc.handle(BOT_CHANNELS.runBehaviorTests, (_event, botId: string, scope: 'behaviors' | 'actions', file?: string) => {
    service()
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot behaviors service is not ready yet.'), { code: 'failed_precondition' })
    return host.behaviors.runTests(botId, scope, file)
  })
  ipc.handle(BOT_CHANNELS.dryRunBehavior, (_event, botId: string, input: { scope: 'behaviors' | 'actions'; file: string; event?: unknown }) => {
    service()
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot behaviors service is not ready yet.'), { code: 'failed_precondition' })
    return host.behaviors.dryRun(botId, input)
  })
  ipc.handle(BOT_CHANNELS.clearBehaviorLogs, (_event, botId: string, behaviorFile?: string) => {
    service()
    getBotRuntimeHost()?.behaviors.clearLogs(botId, behaviorFile)
  })
  ipc.handle(BOT_CHANNELS.setBehaviorMode, (_event, botId: string, mode: 'default' | 'custom') => {
    service()
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot behaviors service is not ready yet.'), { code: 'failed_precondition' })
    return host.behaviors.setMode(botId, mode)
  })
  ipc.handle(BOT_CHANNELS.commitBehaviors, (_event, botId: string, message?: string) => {
    service()
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot behaviors service is not ready yet.'), { code: 'failed_precondition' })
    return host.behaviors.commit(botId, message)
  })
  ipc.handle(BOT_CHANNELS.deployBehaviors, (_event, botId: string, message?: string) => {
    service()
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot behaviors service is not ready yet.'), { code: 'failed_precondition' })
    return host.behaviors.deploy(botId, message)
  })
  ipc.handle(BOT_CHANNELS.rollbackBehaviors, (_event, botId: string, commitHash: string) => {
    service()
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot behaviors service is not ready yet.'), { code: 'failed_precondition' })
    return host.behaviors.rollback(botId, commitHash)
  })
  ipc.handle(BOT_CHANNELS.rebaseBehaviors, (_event, botId: string) => {
    service()
    const host = getBotRuntimeHost()
    if (!host) throw Object.assign(new Error('Bot behaviors service is not ready yet.'), { code: 'failed_precondition' })
    return host.behaviors.startRebase(botId)
  })
  ipc.handle(BOT_CHANNELS.forwardToBot, (_event, botId: string, content: string) => {
    if (typeof botId !== 'string' || typeof content !== 'string' || !content.trim()) {
      throw new Error('Invalid forward payload')
    }
    return service().forwardToBot(botId, content)
  })
  ipc.handle(BOT_CHANNELS.takeOverWorkSession, async (_event, sessionId: string) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new Error('Invalid sessionId')
    }
    const { takeOverBotWorkSession } = await import('./bot-work')
    return takeOverBotWorkSession(service(), sessionId.trim())
  })
  ipc.handle(BOT_CHANNELS.handbackWorkSession, async (_event, sessionId: string, messageId?: string) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new Error('Invalid sessionId')
    }
    const { handbackBotWorkSession } = await import('./bot-work')
    return handbackBotWorkSession(service(), sessionId.trim(), typeof messageId === 'string' && messageId.trim() ? messageId.trim() : undefined)
  })
  ipc.handle(BOT_CHANNELS.startVoiceSession, (_event, botId: string) => {
    service()
    const coordinator = getBotVoiceCoordinator()
    if (!coordinator) throw new Error('Bot voice is not ready yet.')
    if (typeof botId !== 'string' || !botId.trim()) throw new Error('Invalid botId')
    return coordinator.startVoiceSession(botId.trim())
  })
  ipc.handle(BOT_CHANNELS.rotateHome, (_event, botId: string) => service().newHome(botId))
  ipc.handle(BOT_CHANNELS.update, async (_event, input: { id: string; spec: unknown }) => {
    const parsed = parseBotSpec(input?.spec)
    if (!parsed.ok) throw new Error(parsed.error)
    const bots = service()
    await bots.applyUpdate(input.id, parsed.value)
    return bots.get(input.id)
  })
  ipc.handle(BOT_CHANNELS.delete, (_event, botId: string, options?: { deleteData?: boolean }) =>
    service().delete(botId, { deleteData: options?.deleteData === true }))
  ipc.handle(BOT_CHANNELS.deleted, () => service().listDeleted())
  ipc.handle(BOT_CHANNELS.restore, (_event, botId: string) => {
    const bots = service()
    return bots.get(bots.restore(botId).id)
  })
  ipc.handle(BOT_CHANNELS.purge, (_event, botId: string) => service().purge(botId))
  ipc.handle(BOT_CHANNELS.startSandbox, async (_event, botId: string) => {
    await sandboxes().ensureRunning(sandboxBot(botId))
  })
  ipc.handle(BOT_CHANNELS.stopSandbox, (_event, botId: string) => sandboxes().stop(sandboxBot(botId)))
  ipc.handle(BOT_CHANNELS.searchMessages, (_event, query: string, limit?: number) => {
    const bots = getBotService()
    if (!bots?.isEnabled() || typeof query !== 'string') return []
    return searchBotMessagesAsync(query, typeof limit === 'number' ? limit : undefined)
  })
  ipc.handle(BOT_CHANNELS.setPaused, (_event, botId: string, paused: boolean) => service().setPaused(botId, paused === true))
  // The window's own channels: what a bot may reach of the user's is the user's to say, and no tool reaches these.
  ipc.handle(BOT_CHANNELS.access, async (_event, botId: string) => {
    service()
    return (await import('./bot-access')).botAccessView(existingBot(botId))
  })
  ipc.handle(BOT_CHANNELS.setAccess, async (_event, botId: string, change: BotAccessChange) => {
    service()
    await (await import('./bot-control')).changeBotAccess(existingBot(botId), change)
    return (await import('./bot-access')).botAccessView(existingBot(botId))
  })
  ipc.handle(BOT_CHANNELS.accessDevices, async () => {
    service()
    return (await import('./bot-control')).grantableDevices()
  })
  ipc.handle(BOT_CHANNELS.sessions, (_event, botId: string) => listBotDebugSessions(botId))
  ipc.handle(BOT_CHANNELS.sessionPage, (_event, query: BotSessionPageQuery) => {
    service()
    const botId = typeof query?.botId === 'string' ? query.botId : ''
    const role = query?.role === 'work' || query?.role === 'home' || query?.role === 'all' ? query.role : 'all'
    const settled = query?.settled === true
    const limit = typeof query?.limit === 'number' && Number.isFinite(query.limit) ? query.limit : 20
    const offset = typeof query?.offset === 'number' && Number.isFinite(query.offset) ? query.offset : 0
    const parentSessionId = typeof query?.parentSessionId === 'string' && query.parentSessionId ? query.parentSessionId : undefined
    const page = listBotSessionsPage({ botId, role, settled, limit, offset, parentSessionId })
    return {
      sessions: page.sessions.map(({ sessionId, title, role: itemRole, isPinned, projectPath, parentSessionId: parent, childCount }) => ({
        sessionId,
        title,
        ...(itemRole ? { role: itemRole } : {}),
        ...(isPinned !== undefined ? { isPinned } : {}),
        ...(projectPath ? { projectPath } : {}),
        ...(parent ? { parentSessionId: parent } : {}),
        ...(childCount ? { childCount } : {}),
      })),
      total: page.total,
      hasMore: page.hasMore,
    }
  })
  ipc.handle(BOT_CHANNELS.routines, async (_event, botId: string) => {
    service()
    const [{ listAutomationsForBot }, { formatScheduleSummary }] = await Promise.all([import('../db/db-automations'), import('../mcp/automation-tools')])
    const bot = getBotRow(botId)
    // A node bot's routines live on its node.
    const routines: Array<Pick<Automation, 'id' | 'name' | 'schedule' | 'runTarget' | 'enabled' | 'lastRunStatus' | 'lastRunAt' | 'nextRunAt' | 'failureCount'>> = bot && botNodeId(bot)
      ? await listNodeBotRoutines(bot)
      : listAutomationsForBot(botId)
    return routines.map((automation) => ({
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
  ipc.handle(BOT_CHANNELS.setRoutineEnabled, async (_event, automationId: string, enabled: boolean, botId?: string) => {
    service()
    const bot = typeof botId === 'string' ? getBotRow(botId) : null
    if (bot && botNodeId(bot)) return setNodeBotRoutineEnabled(bot.id, automationId, enabled === true)
    const [{ getAutomation, updateAutomation }, { notifyAutomationsListChanged }] = await Promise.all([import('../db/db-automations'), import('../automation-service')])
    const automation = getAutomation(automationId)
    if (!automation?.botId) throw new Error(`Not a bot routine: ${automationId}`)
    updateAutomation(automationId, { enabled: enabled === true })
    notifyAutomationsListChanged(automation.projectPath)
  })
  ipc.handle(BOT_CHANNELS.tools, async (_event, botId: string) => {
    const bots = service()
    const summary = bots.get(botId)
    if (!summary) throw new Error(`Bot not found: ${botId}`)
    const row = getBotRow(botId)
    if (row && botNodeId(row)) {
      const { nodeBotToolsView } = await import('./bot-node')
      return nodeBotToolsView(row)
    }
    const { buildBotToolsView } = await import('./bot-tools-manage')
    return buildBotToolsView(botId, summary.homePath, summary.harnessId)
  })
  ipc.handle(BOT_CHANNELS.reloadTools, async (_event, botId: string) => {
    const summary = service().get(botId)
    if (!summary) throw new Error(`Bot not found: ${botId}`)
    const row = getBotRow(botId)
    if (row && botNodeId(row)) {
      const { nodeReloadBotTools } = await import('./bot-node')
      return nodeReloadBotTools(row)
    }
    const { reloadBotToolsLocal } = await import('./bot-tools-manage')
    return reloadBotToolsLocal(botId, summary.homePath, summary.harnessId)
  })
  ipc.handle(BOT_CHANNELS.removeTool, async (_event, botId: string, kind: BotToolKind, name: string) => {
    const summary = service().get(botId)
    if (!summary) throw new Error(`Bot not found: ${botId}`)
    const row = getBotRow(botId)
    if (row && botNodeId(row)) {
      const { nodeRemoveBotTool } = await import('./bot-node')
      return nodeRemoveBotTool(row, kind, name)
    }
    const { removeBotToolLocal } = await import('./bot-tools-manage')
    return removeBotToolLocal(botId, summary.homePath, summary.harnessId, kind, name)
  })
  ipc.handle(BOT_CHANNELS.toggleMcpServer, async (_event, botId: string, name: string, disabled: boolean) => {
    const summary = service().get(botId)
    if (!summary) throw new Error(`Bot not found: ${botId}`)
    const row = getBotRow(botId)
    if (row && botNodeId(row)) {
      const { nodeToggleBotMcpServer } = await import('./bot-node')
      return nodeToggleBotMcpServer(row, name, disabled === true)
    }
    const { toggleBotMcpServerLocal } = await import('./bot-tools-manage')
    return toggleBotMcpServerLocal(botId, summary.homePath, summary.harnessId, name, disabled === true)
  })
  ipc.handle(BOT_CHANNELS.deleteSecret, async (_event, botId: string, name: string) => {
    const summary = service().get(botId)
    if (!summary) throw new Error(`Bot not found: ${botId}`)
    const row = getBotRow(botId)
    if (row && botNodeId(row)) {
      const [{ deleteBotSecret }, { nodeReloadBotTools, syncNodeBotSecrets }] = await Promise.all([
        import('./bot-secrets'),
        import('./bot-node'),
      ])
      deleteBotSecret(botId, name)
      await syncNodeBotSecrets(row).catch((err) =>
        log.warn('[bots] syncing secrets for %s after delete failed: %s', botId, String(err)),
      )
      return nodeReloadBotTools(row)
    }
    const { deleteBotSecretLocal } = await import('./bot-tools-manage')
    return deleteBotSecretLocal(botId, summary.homePath, summary.harnessId, name)
  })
  ipc.handle(BOT_CHANNELS.checkouts, async (_event, botId: string) => {
    service()
    const [{ getBotRow }, { listBotCheckoutPaths }] = await Promise.all([import('../db/db-bots'), import('./bot-checkouts')])
    const bot = getBotRow(botId)
    return bot ? listBotCheckoutPaths(bot) : []
  })
  ipc.handle(BOT_CHANNELS.files, (_event, botId: string) => {
    const bots = service()
    return botFilesView(bots.homePath(botId), bots.superoneHome(), getBotRow(botId)?.spec?.computer)
  })
  ipc.handle(BOT_CHANNELS.readFile, (_event, botId: string, file: BotFileRef) => {
    const bots = service()
    return readBotFile(bots.superoneHome(), botFilePath(bots.homePath(botId), bots.superoneHome(), file, getBotRow(botId)?.spec?.computer))
  })
  ipc.handle(BOT_CHANNELS.writeFile, (_event, botId: string, file: BotFileRef, text: string) => {
    const bots = service()
    if (typeof text !== 'string') throw new Error('text must be a string')
    writeBotFile(bots.superoneHome(), botFilePath(bots.homePath(botId), bots.superoneHome(), file, getBotRow(botId)?.spec?.computer), text)
  })
  ipc.handle(BOT_CHANNELS.gitOrigin, async (_event, folderPath: string) => {
    if (typeof folderPath !== 'string' || !folderPath.trim()) return null
    try {
      const { gitRun } = await import('../git/git-run')
      const out = (await gitRun(folderPath.trim(), ['config', '--get', 'remote.origin.url'])).trim()
      return out || null
    } catch {
      return null
    }
  })
}

function roomFloor() {
  service()
  const floor = getRoomFloor()
  if (!floor) throw new Error('Rooms are not ready yet.')
  return floor
}

function roomInput(input: { name?: unknown; botIds?: unknown; turnLimit?: unknown }): RoomRowInput {
  const name = typeof input?.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > ROOM_NAME_MAX) throw new Error(`A room needs a name of at most ${ROOM_NAME_MAX} characters.`)
  const botIds = Array.isArray(input?.botIds) ? [...new Set(input.botIds.filter((id): id is string => typeof id === 'string'))] : []
  if (botIds.length < ROOM_MEMBERS_MIN || botIds.length > ROOM_MEMBERS_MAX) throw new Error(`A room has ${ROOM_MEMBERS_MIN} to ${ROOM_MEMBERS_MAX} bots.`)
  for (const id of botIds) {
    const bot = getBotRow(id)
    if (!bot) throw new Error(`Bot not found: ${id}`)
  }
  // Left out, an edit keeps the room's limit; null removes it.
  return { name, botIds, ...(input?.turnLimit !== undefined ? { turnLimit: readRoomTurnLimit(input.turnLimit) } : {}) }
}

function registerRoomIpc(ipc: Pick<IpcMain, 'handle'>): void {
  ipc.handle(BOT_CHANNELS.rooms, () => (getBotService()?.isEnabled() ? getRoomFloor()?.summaries() ?? [] : []))
  ipc.handle(BOT_CHANNELS.createRoom, (_event, input) => {
    const floor = roomFloor()
    const room = createRoomRow(roomInput(input))
    floor.notify(room.id)
    return floor.summary(room)
  })
  ipc.handle(BOT_CHANNELS.updateRoom, (_event, input: { id: string; name?: unknown; botIds?: unknown; turnLimit?: unknown }) => {
    const floor = roomFloor()
    const room = updateRoomRow(input?.id, roomInput(input))
    if (!room) throw new Error(`Room not found: ${input?.id}`)
    floor.notify(room.id)
    return floor.summary(room)
  })
  ipc.handle(BOT_CHANNELS.deleteRoom, async (_event, roomId: string) => {
    const floor = roomFloor()
    await floor.stop(roomId)
    await floor.closeRoom(roomId)
  })
  ipc.handle(BOT_CHANNELS.roomMessages, (_event, roomId: string) => { roomFloor(); return listRoomMessages(roomId) })
  ipc.handle(BOT_CHANNELS.postRoomMessage, (_event, roomId: string, text: string, options?: RoomPostOptions) => roomFloor().post(roomId, { kind: 'user' }, String(text ?? ''), options))
  ipc.handle(BOT_CHANNELS.stopRoom, (_event, roomId: string) => roomFloor().stop(roomId))
  ipc.handle(BOT_CHANNELS.markRoomRead, (_event, roomId: string) => {
    const floor = roomFloor()
    if (markRoomRead(roomId)) floor.notify(roomId)
  })
}

/**
 * The paired machine a definition names, under the id it uses; empty when none
 * is, undefined when the machines cannot be listed (the dialog then does not
 * call it unpaired on a guess).
 */
async function pairedMachine(environmentId: string): Promise<BotConfirmEnvironmentOption[] | undefined> {
  try {
    const { remotePort } = await import('../session/collaboration-remote')
    const match = (await (await remotePort()).listEnvironments()).find((env) => isEnvironment(env, environmentId))
    return match ? [{ environmentId, label: match.label, connected: match.connected, harnessIds: match.harnessIds }] : []
  } catch {
    return undefined
  }
}

/** An archive picked and unpacked, with what the dialog was told it holds. */
const pendingImports = new Map<string, { dir: string; contents?: BotImportContents }>()

function registerMoveIpc(ipc: Pick<IpcMain, 'handle'>): void {
  ipc.handle(BOT_CHANNELS.exportBot, async (_event, botId: string) => {
    const bots = service()
    const bot = bots.get(botId)
    if (!bot) throw new Error(`Bot not found: ${botId}`)
    const { dialog } = await import('electron')
    const picked = await dialog.showSaveDialog({ defaultPath: `${bot.slug}.superone-bot.tar.gz`, filters: [{ name: 'SuperOne bot', extensions: ['gz'] }] })
    if (picked.canceled || !picked.filePath) return null
    const { exportBotHome } = await import('@superone/runtime/fs/bot-archive')
    await exportBotHome(bot.homePath, picked.filePath)
    return picked.filePath
  })
  ipc.handle(BOT_CHANNELS.importPreview, async () => {
    service()
    const { dialog } = await import('electron')
    const picked = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'SuperOne bot', extensions: ['gz', 'tgz'] }] })
    const file = picked.filePaths[0]
    if (picked.canceled || !file) return null
    const { discardBotArchive, extractBotArchive } = await import('@superone/runtime/fs/bot-archive')
    const extracted = await extractBotArchive(file)
    const token = randomUUID()
    const parsed = parseBotSpec(extracted.definition)
    if (!parsed.ok) {
      pendingImports.set(token, { dir: extracted.dir })
      return { token, error: parsed.error }
    }
    try {
      const { readBotImportContents } = await import('./bot-import')
      const contents = readBotImportContents(extracted.dir)
      const environments = parsed.value.computer.kind === 'remote' ? await pairedMachine(parsed.value.computer.environmentId) : undefined
      pendingImports.set(token, { dir: extracted.dir, contents })
      return { token, spec: parsed.value, contents, ...(environments ? { environments } : {}) }
    } catch (err) {
      // What it would install cannot be shown, so it is not offered for import.
      discardBotArchive(extracted.dir)
      throw err
    }
  })
  ipc.handle(BOT_CHANNELS.importBot, async (_event, input: { token: string; spec: unknown; exclude?: unknown; copyRest?: unknown; includePrograms?: unknown }) => {
    const bots = service()
    const pending = pendingImports.get(input?.token)
    if (!pending) throw new Error('This import was cancelled or already done. Pick the archive again.')
    const parsed = parseBotSpec(input.spec)
    if (!parsed.ok) throw new Error(parsed.error)
    const { listedExclusions } = await import('./bot-import')
    const row = bots.importBot(
      parsed.value,
      pending.dir,
      listedExclusions(pending.contents, input.exclude),
      input.copyRest === true,
      input.includePrograms === true,
    )
    pendingImports.delete(input.token)
    const { discardBotArchive } = await import('@superone/runtime/fs/bot-archive')
    discardBotArchive(pending.dir)
    return bots.get(row.id)
  })
  ipc.handle(BOT_CHANNELS.importCancel, async (_event, token: string) => {
    const pending = pendingImports.get(token)
    pendingImports.delete(token)
    if (pending) (await import('@superone/runtime/fs/bot-archive')).discardBotArchive(pending.dir)
  })
}

export function unregisterBotIpc(ipc: Pick<IpcMain, 'removeHandler'>): void {
  for (const [key, channel] of Object.entries(BOT_CHANNELS)) {
    if (key !== 'changed' && key !== 'roomsChanged' && key !== 'reactionsChanged' && key !== 'homeChanged') ipc.removeHandler(channel)
  }
}
