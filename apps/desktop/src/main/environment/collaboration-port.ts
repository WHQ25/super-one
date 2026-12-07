/**
 * Collaboration's view of paired machines, served by EnvironmentHost: the
 * gateway calls a remote spawn child needs, keyed by connectionId (which
 * changes on re-pair, so collaboration stores environmentIds instead).
 */

import type { SessionAgentProfile } from '@superone/shared/agent-types'
import { nodeProjectsDir, type NodeAgentSettings } from '@superone/shared/environment'
import type { RemoteCollaborationPort } from '../session/collaboration-remote'
import { getEnvironmentHost } from './environment-host'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'

export function environmentHostCollaborationPort(): RemoteCollaborationPort {
  const host = getEnvironmentHost()
  const gateway = async (connectionId: string): Promise<RemoteEnvironmentGateway> => {
    const env = (await host.listEnvironments({ includeDescriptors: false }))
      .find((item) => item.connectionId === connectionId)
    const gw = env ? host.getGateway(env.environmentId) : null
    if (!(gw instanceof RemoteEnvironmentGateway)) {
      throw Object.assign(new Error('environment is not connected'), { code: 'failed_precondition' })
    }
    return gw
  }
  return {
    async listEnvironments() {
      const items = await host.listEnvironments({ includeDescriptors: true })
      return items.filter((item) => item.kind === 'remote').map((item) => ({
        environmentId: item.environmentId,
        connectionId: item.connectionId,
        label: item.label,
        connected: item.state === 'connected',
        harnessIds: item.capabilities?.harnessIds ?? [],
      }))
    },
    listProjects: (connectionId) => host.listProjects(connectionId, { refresh: true }),
    async projectsDir(connectionId) {
      const result = await (await gateway(connectionId)).settingsGet() as { settings?: NodeAgentSettings } | null
      return nodeProjectsDir(result?.settings ?? {})
    },
    clone: (connectionId, input) => host.cloneRepository(connectionId, { ...input, ifExists: 'reuse-or-rename' }),
    async fetch(connectionId, projectId) {
      await (await gateway(connectionId)).gitFetch(projectId, 'origin')
    },
    async activateWorktree(connectionId, projectId, input) {
      const { commandKey, ...request } = input
      return await (await gateway(connectionId)).gitWorktreeActivate(projectId, request, commandKey) as { path: string }
    },
    async rollbackWorktree(connectionId, input) {
      const { commandKey, projectId, ...request } = input
      await (await gateway(connectionId)).gitWorktreeRollback(projectId, request, commandKey)
    },
    async listProfiles(connectionId, force) {
      return await (await gateway(connectionId)).collaborationListProfiles(force === true) as SessionAgentProfile[]
    },
    async createSession(connectionId, input) {
      return (await gateway(connectionId)).sessions.create({
        project: { environmentId: input.environmentId, projectId: input.projectId },
        providerId: input.providerId,
        title: input.title,
        cwd: input.cwd,
        ...(input.systemPromptAppend ? { systemPromptAppend: input.systemPromptAppend } : {}),
        ...(input.externalParentSessionId
          ? {
              externalParent: {
                sessionId: input.externalParentSessionId,
                ...(input.externalParentGrantId ? { grantId: input.externalParentGrantId } : {}),
              },
            }
          : {}),
        options: input.options,
        commandKey: input.commandKey,
      })
    },
    send(connectionId, input) {
      return new Promise<void>((resolve, reject) => {
        host.sendSessionMessage(connectionId, {
          ...input,
          // Nobody echoed this turn's text; show it from the node's events.
          echoUserMessage: true,
          onAccepted: resolve,
        }).then(() => resolve(), reject)
      })
    },
    async eventHead(connectionId) {
      return (await gateway(connectionId)).eventHeadSequence()
    },
    listEvents: (connectionId, afterSequence) => host.listSessionEvents(connectionId, afterSequence),
    watchEvents: (connectionId, sessionId, onEvent) => host.watchRemoteSessionEvents(connectionId, sessionId, onEvent),
    onConnectionChange: (listener) => host.onStatusChange(() => listener()),
    async getSession(connectionId, sessionId) {
      const record = await host.getSession(connectionId, sessionId, { includeTranscript: false }) as {
        status?: string
        pendingInteraction?: unknown
        title?: string | null
        projectId?: string
        harnessId?: string
        providerId?: string
        acpAgentId?: string | null
        cwd?: string | null
      } | null
      if (!record) return null
      return {
        status: record.status ?? 'idle',
        pendingInteraction: record.pendingInteraction ?? null,
        title: record.title ?? null,
        ...(record.projectId ? { projectId: record.projectId } : {}),
        ...(record.harnessId ? { harnessId: record.harnessId } : {}),
        ...(record.providerId ? { providerId: record.providerId } : {}),
        ...(record.acpAgentId ? { acpAgentId: record.acpAgentId } : {}),
        ...(record.cwd ? { cwd: record.cwd } : {}),
      }
    },
    async gitDivergence(connectionId, projectId, cwd) {
      return await (await gateway(connectionId)).gitStatus(projectId, { ...(cwd ? { cwd } : {}), divergence: true }) as {
        upstream?: string | null
        unpushedCommits?: number
        porcelain?: string
      }
    },
    async requestAgentsConfirm(connectionId, input) {
      return (await gateway(connectionId)).requestAgentsConfirm(input)
    },
    linkExternalPeer: (connectionId, input) => host.linkCollaborationPeer(connectionId, input),
  }
}
