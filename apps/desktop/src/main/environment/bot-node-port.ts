/**
 * A node-bound bot's view of paired machines, served by EnvironmentHost
 * (docs/features/bots.md §On a paired node).
 */

import { isEnvironment } from '@superone/shared/environment/client-view'
import { remoteProjectKey } from '@superone/shared/remote-resource-key'
import type { ConfigConfirmPayload, HarnessId } from '@superone/shared/agent-types'
import type { BotToolKind } from '@superone/shared/bot-management'
import type { BotReachDeps } from '../bots/bot-desktop-reach'
import type { BotNodePort } from '../bots/bot-node'
import { connectedEnvironment } from '../session/collaboration-remote'
import { getEnvironmentHost } from './environment-host'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'
import { withinSessionZone } from './sync-zone-paths'

/** The gateway of the node behind a connection. Throws when that node is not connected. */
async function nodeGateway(connectionId: string): Promise<RemoteEnvironmentGateway> {
  const host = getEnvironmentHost()
  const env = (await host.listEnvironments({ includeDescriptors: false })).find((item) => item.connectionId === connectionId)
  const gw = env ? host.getGateway(env.environmentId) : null
  if (!(gw instanceof RemoteEnvironmentGateway)) {
    throw Object.assign(new Error('The bot\'s computer is not connected.'), { code: 'failed_precondition' })
  }
  return gw
}

/** What the rules for a node bot's reach onto this desktop read of this machine and of the bot's node. */
export function environmentHostBotReachDeps(): BotReachDeps {
  const settings = (answer: unknown): Record<string, unknown> => ((answer as { settings?: Record<string, unknown> } | null)?.settings ?? {})
  return {
    environmentIdOf: (connectionId) => getEnvironmentHost().environmentIdOf(connectionId),
    withinSessionZone,
    nodeSettings: async (connectionId) => settings(await (await nodeGateway(connectionId)).settingsGet()),
    patchNodeSettings: async (connectionId, patch) => settings(await (await nodeGateway(connectionId)).settingsPatch(patch)),
  }
}

export function environmentHostBotNodePort(): BotNodePort {
  const host = getEnvironmentHost()
  const gateway = nodeGateway
  return {
    async environment(environmentId) {
      const env = await connectedEnvironment(environmentId)
      const gw = host.getGateway(env.environmentId)
      // Asked for when the list above did not leave one: a pause must not be taken for unsupported because the answer lagged.
      const capabilities = gw instanceof RemoteEnvironmentGateway ? (gw.cachedDescriptor ?? await gw.getDescriptor().catch(() => null))?.capabilities : undefined
      return { connectionId: env.connectionId, label: env.label, harnessIds: env.harnessIds, roomTools: capabilities?.botRoomTools === true, pause: capabilities?.botPause === true, explicitHome: capabilities?.botExplicitHome === true }
    },
    async paired(environmentId) {
      return (await host.listEnvironments({ includeDescriptors: false })).some((item) => isEnvironment(item, environmentId))
    },
    async openHome(connectionId, path) {
      const project = await (await gateway(connectionId)).openProject(path, undefined, true)
      return { projectId: project.projectId, path: project.path }
    },
    async writeFile(connectionId, input) {
      await (await gateway(connectionId)).workspace.writeFile({
        project: { environmentId: input.environmentId, projectId: input.projectId },
        relativePath: input.relativePath,
        content: input.content,
      })
    },
    async createSession(connectionId, input) {
      return (await gateway(connectionId)).sessions.create({
        project: { environmentId: input.environmentId, projectId: input.projectId },
        providerId: input.providerId,
        title: input.title,
        systemPromptAppend: input.systemPromptAppend,
        bot: input.bot,
        options: input.options,
      })
    },
    projectKey: (connectionId, path) => remoteProjectKey(connectionId, path),
    async callAutomation(connectionId, method, input) {
      return (await gateway(connectionId)).callAutomation(method, input)
    },
    async sessionState(connectionId, sessionId) {
      const record = await host.getSession(connectionId, sessionId, { includeTranscript: true }) as {
        status?: string; pendingInteraction?: unknown; transcript?: Array<{ role?: string; text?: string }>
      } | null
      if (!record) return null
      return {
        status: record.status ?? 'idle',
        waiting: record.pendingInteraction != null,
        transcript: (record.transcript ?? []).map((block) => ({ role: String(block.role ?? ''), text: String(block.text ?? '') })),
      }
    },
    sendHostTurn(connectionId, input) {
      return new Promise<void>((resolve, reject) => {
        host.sendSessionMessage(connectionId, {
          ...input,
          source: 'task-notification',
          // Nobody echoed this turn's text; the node's events carry it.
          echoUserMessage: true,
          onAccepted: resolve,
        }).then(() => resolve(), reject)
      })
    },
    watchSession: (connectionId, sessionId, onEvent) => host.watchRemoteSessionEvents(connectionId, sessionId, onEvent),
    async interrupt(connectionId, sessionId) {
      await host.interruptSession(connectionId, sessionId)
    },
    async forkHidden(connectionId, sessionId) {
      const forked = await host.forkSession(connectionId, { sessionId, mode: 'local' })
      if (!forked.ok) return null
      await host.setSessionUiFlags(connectionId, forked.sessionId, { isHidden: true })
      return forked.sessionId
    },
    async removeSession(connectionId, sessionId) {
      await host.removeSession(connectionId, sessionId)
    },
    async listDir(connectionId, ref) {
      try {
        const entries = await (await gateway(connectionId)).workspace.listDir({
          project: { environmentId: ref.environmentId, projectId: ref.projectId }, relativePath: ref.relativePath,
        })
        return entries.map((entry) => ({ name: entry.name, type: entry.type }))
      } catch (err) {
        if ((err as { code?: string }).code === 'not_found') return []
        throw err
      }
    },
    async readFile(connectionId, ref) {
      const read = await (await gateway(connectionId)).workspace.readFile({
        project: { environmentId: ref.environmentId, projectId: ref.projectId }, relativePath: ref.relativePath,
      })
      return typeof read.content === 'string' ? read.content : Buffer.from(read.content).toString('utf8')
    },
    async appendLearnedNotice(connectionId, sessionId, notes) {
      await (await gateway(connectionId)).appendBotNotice(sessionId, notes)
    },
    async setBotPaused(connectionId, botId, paused) {
      return (await gateway(connectionId)).setBotPaused(botId, paused)
    },
    async syncBotSecrets(connectionId, botId, secrets) {
      await (await gateway(connectionId)).syncBotSecrets(botId, secrets)
    },
    async requestConfigConfirm(connectionId, input: {
      sessionId: string
      interactionId?: string
      toolName?: string
      input?: Record<string, unknown>
      message: string
      configConfirm: ConfigConfirmPayload
    }) {
      return (await gateway(connectionId)).requestConfigConfirm(input)
    },
    async botTools(connectionId, botId, harnessId: HarnessId) {
      return (await gateway(connectionId)).botTools(botId, harnessId)
    },
    async reloadBotTools(connectionId, botId, harnessId: HarnessId) {
      return (await gateway(connectionId)).reloadBotTools(botId, harnessId)
    },
    async toggleBotMcpServer(connectionId, botId, harnessId: HarnessId, name, disabled) {
      return (await gateway(connectionId)).toggleBotMcpServer(botId, harnessId, name, disabled)
    },
    async removeBotTool(connectionId, botId, harnessId: HarnessId, kind: BotToolKind, name) {
      return (await gateway(connectionId)).removeBotTool(botId, harnessId, kind, name)
    },
  }
}
