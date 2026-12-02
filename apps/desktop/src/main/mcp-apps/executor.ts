import type { SessionEventHub } from '../stream/session-event-hub'
import { getMcpAppResourceStore as resourceStore } from './resource-store'
import { mcpAppServerTitle } from '@superone/shared/mcp-apps-metadata'
import type { McpAppResourceSnapshot } from '@superone/shared/mcp-app-resource'
import { randomUUID } from 'node:crypto'
import type { AgentEvent } from '@superone/shared/agent-types'
import { mcpAppContent } from '@superone/shared/mcp-apps-content'
import { parseMcpAppStandaloneSessionId } from '@superone/shared/mcp-app-entrypoints'
import { parseSessionKey, type SessionRef } from '@superone/shared/environment/refs'
import { McpAppsError } from '@superone/shared/mcp-apps'
import type { McpAppHostRequest, McpAppHostResult, McpAppRequester, ToolAppAttachment } from '@superone/shared/mcp-apps'
import { findMcpAppAttachment, mcpAppEventAttachments } from '@superone/shared/mcp-apps-state'
import { RemoteMcpAppFreshness } from './remote-freshness'
import type { SessionManagerImpl } from '../session/session-manager'
import { untilAdmitted } from '../session/admission'
import type { sendPhoneMcpAppMessage } from '../session/mcp-app-send'
import { McpAppExecutor, type McpAppResolvedTarget } from './executor-core'
import { routeMcpAppsProviderRequest } from './provider-ipc'
import { mcpAppSessionKey } from './session-key'
import { watchSessionCloses, watchSessionDeletes } from '../session/session-list-watch'
import { resolveMcpAppOpenFile } from './open-file'
import { chooseMcpAppDownloadPath } from './download-dialog'
import { saveMcpAppDownloads } from './download-file'
import { hostFileApp, hostOpenedApp, readHostFile, releaseHostFileApps, subscribeHostFile, unsubscribeHostFile, updateHostOpenedApp, writeHostFile } from './host-files'
import { getMcpAppToolsRegistry } from './app-tools-registry'
import { releaseMobileMcpAppToolSurface } from './app-tools-ipc'

interface MobileSender {
  remoteSendMcpAppMessage(input: Parameters<typeof sendPhoneMcpAppMessage>[1], source: Parameters<typeof sendPhoneMcpAppMessage>[2], onAccepted: () => void): Promise<void>
}

let executor: McpAppExecutor | undefined
const remoteFreshness = new RemoteMcpAppFreshness()

function acceptedSend(deliver: (onAccepted: () => void) => Promise<unknown>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new McpAppsError('cancelled', 'MCP App message cancelled'))
  return untilAdmitted(deliver, () => new McpAppsError('not_connected', 'MCP App message was not admitted'))
}

export function initializeMcpAppExecutor(manager: SessionManagerImpl, mobile: MobileSender, hub: SessionEventHub): void {
  if (executor) return
  const local = (id: string) => manager.getSession(id) ?? manager.resumeSession(id, { passive: true })
  const resolve = async (ref: SessionRef, appInstanceId: string, messageId: string | undefined, signal: AbortSignal): Promise<McpAppResolvedTarget> => {
    const opened = hostOpenedApp(ref, appInstanceId)
    if (opened) return { ref, node: 'local', projectPath: opened.projectPath, messageId: '', app: opened.app }
    if (ref.environmentId === 'local') {
      const session = local(ref.sessionId)
      const target = findMcpAppAttachment(session.snapshot.messages, appInstanceId, messageId)
      if (!target) throw new McpAppsError('denied', 'MCP App attachment was not found in this session')
      return { ref, node: 'local', projectPath: session.projectPath, ...target }
    }
    const { getEnvironmentHost } = await import('../environment/environment-host')
    const host = getEnvironmentHost()
    const node = host.connections.listKnown().find(value => value.connectionId === ref.environmentId)?.environmentId
    if (!node) throw new McpAppsError('not_connected', 'MCP App node connection unavailable')
    if (signal.aborted) throw new McpAppsError('cancelled', 'MCP App request cancelled')
    const resolved = await host.resolveMcpAppAttachment(ref.environmentId, { sessionId: ref.sessionId, appInstanceId, messageId })
    if (!resolved.ok) throw new McpAppsError(resolved.error.code, resolved.error.message)
    const path = resolved.value.projectId
    if (!path) throw new McpAppsError('not_connected', 'MCP App session project unavailable')
    // A desktop node binds its own sessions' Apps to `local`, its name for itself.
    const bound = resolved.value.app.binding.node === 'local' ? 'local' : node
    return { ref, node: bound, projectPath: `remote:${ref.environmentId}:${path}`, ...resolved.value }
  }
  executor = new McpAppExecutor({
    resolve,
    async persist(target, update, signal) {
      if (signal.aborted) throw new McpAppsError('cancelled', 'MCP App request cancelled')
      const compact = update.resource?.html !== undefined ? { ...update, resource: resourceStore().put(update.resource as McpAppResourceSnapshot) } : update
      const opened = hostOpenedApp(target.ref, target.app.appInstanceId)
      if (opened) {
        if (
          update.modelContext !== undefined
          && !('path' in opened)
          && target.ref.environmentId === 'local'
          && !parseMcpAppStandaloneSessionId(target.ref.sessionId)
        ) {
          local(target.ref.sessionId).lease.assertMutation()
        }
        updateHostOpenedApp(opened, compact)
        return
      }
      const event: AgentEvent = { type: 'mcp_app_updated', sessionId: target.ref.sessionId, projectPath: target.projectPath,
        messageId: target.messageId, appInstanceId: target.app.appInstanceId, update: compact }
      if (target.ref.environmentId === 'local') {
        const session = local(target.ref.sessionId)
        if (update.modelContext !== undefined) session.lease.assertMutation()
        session.emitHostEvent(event)
      }
      else {
        const { getEnvironmentHost } = await import('../environment/environment-host')
        const result = await getEnvironmentHost().updateMcpAppState(target.ref.environmentId, { sessionId: target.ref.sessionId, appInstanceId: target.app.appInstanceId, update })
        if (!result.ok) throw new McpAppsError(result.error.code, result.error.message)
        hub.publish({ event, source: 'remote-update' })
      }
    },
    async hydrateResource(target, signal) {
      if (!target.app.resource) throw new McpAppsError('invalid', 'Saved MCP App resource is unavailable')
      if (target.ref.environmentId === 'local') return resourceStore().hydrate(target.app.resource)
      try { return resourceStore().hydrate(target.app.resource) } catch { /* Fetch an owning-node snapshot, never current server HTML. */ }
      const { getEnvironmentHost } = await import('../environment/environment-host')
      const result = await getEnvironmentHost().loadMcpAppResource(target.ref.environmentId, { sessionId: target.ref.sessionId, appInstanceId: target.app.appInstanceId })
      if (!result.ok) throw new McpAppsError(result.error.code, result.error.message)
      if (signal.aborted) throw new McpAppsError('cancelled', 'MCP App resource load cancelled')
      const reference = resourceStore().put(result.value)
      if (reference.hash !== target.app.resource.hash) throw new McpAppsError('invalid', 'Saved MCP App resource changed')
      return { ...target.app.resource, html: result.value.html }
    },
    async provider(target, operation, signal) {
      if (signal.aborted) throw new McpAppsError('cancelled', 'MCP App request cancelled')
      return routeMcpAppsProviderRequest(id => local(id), target.ref.environmentId, { ...operation, binding: target.app.binding, origin: target.app.origin! }, signal, { propagateTransportErrors: true })
    },
    async hostResource(target, request, signal) {
      const file = hostFileApp(target.ref, target.app.appInstanceId)
      if (!file) throw new McpAppsError('denied', 'Host resources are unavailable to this App')
      if (signal.aborted) throw new McpAppsError('cancelled', 'MCP App request cancelled')
      switch (request.kind) {
        case 'read': return readHostFile(file, request.uri, request.representation)
        case 'write': return writeHostFile(file, request.params)
        case 'subscribe': return subscribeHostFile(file, request.uri)
        case 'unsubscribe': return unsubscribeHostFile(file)
      }
    },
    fileToolMeta(target) {
      const file = hostFileApp(target.ref, target.app.appInstanceId)
      return file ? { 'openai/resource': { path: file.path } } : {}
    },
    openFile: (target, path) => resolveMcpAppOpenFile(target.projectPath, path),
    downloadFile: (target, contents, read, signal) => saveMcpAppDownloads(contents, { read, choosePath: name => chooseMcpAppDownloadPath(mcpAppServerTitle(target.app), name) }, signal),
    async createMessageSession(target, signal, mode) {
      if (signal.aborted) throw new McpAppsError('cancelled', 'MCP App message cancelled')
      if (target.ref.environmentId === 'local') {
        const standalone = parseMcpAppStandaloneSessionId(target.ref.sessionId)
        if (standalone) {
          const opened = hostOpenedApp(target.ref, target.app.appInstanceId)
          if (mode !== 'new' && opened && !('path' in opened) && opened.pairedSession) {
            const existing = manager.getSession(opened.pairedSession.sessionId)
            if (existing) {
              return { ref: { environmentId: 'local', sessionId: existing.id }, projectPath: opened.pairedSession.projectPath }
            }
          }
          let projectPath = standalone.projectPath
          if (!projectPath) {
            const { getEnvironmentHost } = await import('../environment/environment-host')
            projectPath = (await getEnvironmentHost().listProjects('local'))[0]?.path ?? ''
          }
          if (!projectPath) {
            throw new McpAppsError('not_connected', 'Open a project folder before starting a conversation from this MCP App')
          }
          const session = manager.createSession({
            projectPath,
            cwd: projectPath,
            providerId: standalone.harness,
          })
          if (opened && !('path' in opened)) {
            opened.pairedSession = { sessionId: session.id, projectPath }
          }
          return { ref: { environmentId: 'local', sessionId: session.id }, projectPath }
        }
        const owner = local(target.ref.sessionId)
        const source = owner.snapshot
        const settings = owner.getUiSettings()
        const sandbox = owner.getCurrentSandboxInfo()
        const session = manager.createSession({
          projectPath: source.projectPath, cwd: source.cwd, gitBranch: source.gitBranch,
          providerId: source.providerId, apiProviderId: source.apiProviderId,
          model: source.selectedModel ?? undefined, effort: owner.getSelectedEffort(),
          permissionMode: owner.getCurrentPermissionMode(),
          sandboxMode: !sandbox.enabled ? 'off' : sandbox.autoAllowBash ? 'auto' : 'on',
          codexServiceTier: settings.selectedCodexServiceTier, acpAgentId: source.acpAgentId,
        })
        if (session.snapshot.harnessId !== source.harnessId) throw new McpAppsError('invalid', 'New conversation harness does not match its source')
        session.broadcastSettingsPatch(settings)
        return { ref: { environmentId: 'local', sessionId: session.id }, projectPath: source.projectPath }
      }
      const { getEnvironmentHost } = await import('../environment/environment-host')
      const host = getEnvironmentHost()
      const source = await host.getSession(target.ref.environmentId, target.ref.sessionId) as {
        projectId?: string; providerId?: string; harnessId?: string; cwd?: string | null
        model?: string | null; effort?: string | null; permissionMode?: string | null; sandboxMode?: string | null; apiProviderId?: string | null
      } | null
      if (!source?.projectId || !source.providerId || !source.harnessId) throw new McpAppsError('not_connected', 'MCP App source conversation settings are unavailable')
      const session = await host.createSession(target.ref.environmentId, {
        projectId: source.projectId, providerId: source.providerId, harnessId: source.harnessId, cwd: source.cwd ?? null,
        settings: { model: source.model ?? null, effort: source.effort ?? null, permissionMode: source.permissionMode ?? null,
          sandboxMode: source.sandboxMode ?? null, apiProviderId: source.apiProviderId ?? null },
      })
      return { ref: { ...target.ref, sessionId: session.sessionId }, projectPath: target.projectPath }
    },
    async sendMessage(target, params, requester, signal) {
      const clientMessageId = randomUUID()
      const { text, ...display } = mcpAppContent(params.content, mcpAppServerTitle(target.app), `mcp:${clientMessageId}`)
      const content = `[MCP App: ${target.app.binding.server}]\n${text}`
      const { images, userMessageContent, contexts } = display
      if (requester.kind === 'mobile' && target.ref.environmentId === 'local') {
        await acceptedSend(onAccepted => mobile.remoteSendMcpAppMessage({ projectPath: target.projectPath, sessionId: target.ref.sessionId,
          request: { content, images, userMessageContent, contexts, clientMessageId, priority: 'next' } },
        { deviceId: requester.deviceId, transport: requester.transport ?? 'lan' }, onAccepted), signal)
      } else if (target.ref.environmentId === 'local') {
        await acceptedSend(onAccepted => local(target.ref.sessionId).send({ content, images, userMessageContent, contexts, clientMessageId, priority: 'next' }, { onAccepted }), signal)
      } else {
        const { getEnvironmentHost } = await import('../environment/environment-host')
        await acceptedSend(onAccepted => getEnvironmentHost().sendSessionMessage(target.ref.environmentId, {
          sessionId: target.ref.sessionId, text: content, images, userMessageContent, contexts, echoUserMessage: true, clientMessageId, projectPath: target.projectPath, onAccepted,
        }), signal)
      }
    },
  })
  hub.subscribe({
    name: 'mcp-apps',
    sources: ['session'],
    replay: false,
    deliver: ({ event, sessionId }) => {
      for (const app of mcpAppEventAttachments(event)) executor!.observeLive({ environmentId: 'local', sessionId: sessionId! }, app)
    },
  })
  getMcpAppToolsRegistry().setPreferredRequesterResolver((key) => {
    const ref = parseSessionKey(key)
    if (!ref || ref.environmentId !== 'local') return undefined
    const session = manager.getSession(ref.sessionId)
    if (!session) return undefined
    const phone = session.lease.phoneDeviceId
    if (phone) return `mobile:${phone}`
    if (session.lease.current?.delegate?.startsWith('window:')) return 'desktop'
    return undefined
  })
  const releaseSession = (ref: SessionRef) => {
    executor!.releaseSession(ref)
    remoteFreshness.releaseSession(ref)
    releaseHostFileApps(ref)
    getMcpAppToolsRegistry().releaseSession(ref)
  }
  watchSessionCloses(releaseSession)
  watchSessionDeletes(ids => { for (const sessionId of ids) releaseSession({ environmentId: 'local', sessionId }) })
  // Time-based cleanup only applies to short-lived approvals/rate windows.
  // A quiet live View keeps its activation until session/requester teardown.
  setInterval(() => executor!.sweepExpired(), 60_000).unref()
}

export function releaseMcpAppRequester(requester: McpAppRequester): void {
  executor?.releaseRequester(requester)
  getMcpAppToolsRegistry().releaseRequester(requester)
  if (requester.kind === 'mobile') releaseMobileMcpAppToolSurface(requester.deviceId)
}

/** A View the host just opened itself is live, like one from a new provider event. */
export function activateMcpAppHostView(ref: SessionRef, app: ToolAppAttachment): void { executor?.observeLive(ref, app) }

/** Remote hydrate never calls this; only the live turn stream establishes freshness. */
export function observeRemoteMcpAppEvent(event: AgentEvent): void {
  if (!executor || !event.sessionId || !event.projectPath) return
  const ref = parseSessionKey(mcpAppSessionKey(event.projectPath, event.sessionId))!
  for (const app of remoteFreshness.observeAll(ref, event)) executor.observeLive(ref, app)
}

/** The only View-to-host execution entry, shared by desktop IPC and paired devices. */
export async function resolveMcpAppHostAttachment(request: Pick<McpAppHostRequest, 'sessionKey' | 'appInstanceId' | 'messageId'>, signal = new AbortController().signal): Promise<McpAppResolvedTarget> {
  if (!executor) throw new McpAppsError('not_connected', 'MCP App host executor is not available')
  return executor.resolve(request, signal)
}

export async function executeMcpAppHostRequest(request: McpAppHostRequest, requester: McpAppRequester, signal = new AbortController().signal, validateTarget?: (target: McpAppResolvedTarget) => void): Promise<McpAppHostResult> {
  if (!executor) return { ok: false, error: { code: 'not_connected', message: 'MCP App host executor is not available' } }
  return executor.execute(request, requester, signal, validateTarget)
}

export function isMcpAppHostActive(target: McpAppResolvedTarget): boolean {
  return executor?.isActive(target) ?? false
}
