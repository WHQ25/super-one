import { join } from 'node:path'
import type { HarnessId } from '@superone/shared/agent-types'
import type { RpcContext, RpcExtensionDispatch, RpcResult } from '@superone/runtime/server'
import { mapThrown, requireScopes } from '@superone/runtime/server/rpc-helpers'
import { meshFilePathRefused, meshHarnessFilterActive, meshSessionVisible } from '@superone/runtime/server/mesh-visibility'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import type { AgentService } from '../agent/agent-service'
import { createPhoneSessionMethods, type PhoneSessionMethodHost } from './phone-session-methods'
import { createPhoneVoiceMethods, type PhoneVoiceHost } from './phone-voice-methods'
import { parseSessionSearchProjectPaths } from '@superone/shared/session-title-search'
import { phoneMethodOptionalText, phoneMethodText as text } from './phone-method-input'
import { phoneMethodScopes } from './phone-method-scopes'
import { MCP_APP_CONTROL_OPERATIONS } from '@superone/shared/environment/mcp-apps-rpc'
import type { McpAppDeviceRequest } from '@superone/shared/agent-types'
import { deviceMcpAppHostRequest, executeDeviceMcpAppRequest } from '../mcp-apps/mobile-request'
import type { EnvironmentMentionCandidate } from '@superone/shared/environment-mention'
import { isExpoPushToken } from '@superone/shared/notification-channels'

/**
 * What the phone methods ask of the desktop: the projections its window and
 * the phone link already build, served as native RPC extensions.
 */
export interface PhoneMethodHost {
  mcpAppsRequest?: typeof executeDeviceMcpAppRequest
  sessions?: PhoneSessionMethodHost
  voice?: PhoneVoiceHost
  agent: Pick<AgentService,
    | 'remoteSystemInfo' | 'remoteProjectResources' | 'remoteHarnessOptions' | 'remoteAttachment' | 'remoteSessionActivity'
    | 'remoteSearchMentions' | 'remoteSearchMcpMentions' | 'remoteReadMcpMentions' | 'remoteMcpServers' | 'markRemoteSeen' | 'markRemoteUnseen'
    | 'remoteReadFile' | 'remoteVideoPoster' | 'remoteUpload' | 'remoteUploadComplete' | 'remoteListDirectory' | 'remoteCreateDirectory'
    | 'remoteUsage'
  >
  /** Phone-assisted desktop pairing; absent when this desktop cannot pair. */
  desktopPair?: (input: { kind: 'mint'; controllerName: string } | { kind: 'pair'; nodeCode: string; nodeName: string }) => Promise<unknown>
  /** Store the calling phone's Expo push token (null stops pushes); false when the phone is not paired. */
  registerPush?: (deviceId: string, token: string | null, route: string | null) => boolean
  /** This machine, remote nodes, and other desktops for `@env`. Absent callers get an empty catalog. */
  mentionTargets?: () => Promise<EnvironmentMentionCandidate[]>
}

type Handler = (p: Record<string, unknown>, ctx: RpcContext) => unknown | Promise<unknown>

class InvalidArgument extends Error {
  readonly code = 'invalid_argument'
}

function optionalText(p: Record<string, unknown>, key: string): string | undefined {
  return typeof p[key] === 'string' && p[key] ? (p[key] as string) : undefined
}

function projectPath(ctx: RpcContext, projectId: string): string {
  const path = ctx.projects?.get(projectId)?.path
  if (!path) throw Object.assign(new Error('project not found'), { code: 'not_found' })
  return path
}

/** A session's project folder, as the desktop projections address it. */
function sessionProjectPath(ctx: RpcContext, sessionId: string): string {
  const record = ctx.sessions?.get(sessionId)
  if (!record) throw Object.assign(new Error('session not found'), { code: 'not_found' })
  return projectPath(ctx, record.projectId)
}

/** The paired device behind a phone's client session (`phone:<deviceId>`). */
function deviceOf(ctx: RpcContext): string {
  return ctx.client.clientSessionId.replace(/^phone:/, '')
}

/** How file bytes reach this phone: a signed LAN URL, or sealed through relay storage. */
function transportOf(ctx: RpcContext): 'lan' | 'relay' {
  return ctx.streams?.delivery?.policy.tier === 'relay' ? 'relay' : 'lan'
}

/** A file named by a host path, or by a session root and a path under it. */
function fileInput(p: Record<string, unknown>) {
  return { path: text(p, 'path'), root: optionalText(p, 'root'), sessionId: optionalText(p, 'sessionId') }
}

/**
 * The connection whose clone parent a phone reads or saves. The desktop keys
 * `defaultClonePaths` by connection, as its add-project dialog does: `local`
 * for itself, a node's connection id for that node.
 */
async function clonePathConnection(p: Record<string, unknown>): Promise<string> {
  const connectionId = optionalText(p, 'connectionId') ?? 'local'
  if (connectionId === 'local') return connectionId
  const { getEnvironmentHost } = await import('../environment/environment-host')
  const environments = await getEnvironmentHost().listEnvironments()
  if (!environments.some((item) => item.connectionId === connectionId)) {
    throw Object.assign(new Error('environment not found'), { code: 'not_found' })
  }
  return connectionId
}

function assertMeshFileAllowed(ctx: RpcContext, targetPath: string | undefined): void {
  if (!targetPath || ctx.client.mesh !== true || !ctx.mesh?.nodeHome) return
  if (meshFilePathRefused(targetPath, ctx.mesh.nodeHome)) {
    throw Object.assign(new Error('node home is not accessible'), { code: 'forbidden' })
  }
}

function rowHarnessId(ctx: RpcContext, row: { sessionId: string; provider?: string | null }): string | null | undefined {
  return ctx.sessions?.get(row.sessionId)?.harnessId
    ?? (typeof row.provider === 'string' && row.provider ? baseSessionProviderId(row.provider) : undefined)
}

function filterSessionListResult<T extends { sessions?: Array<{ sessionId: string; provider?: string | null }>; totalCount?: number }>(
  ctx: RpcContext,
  page: T,
): T {
  if (!page.sessions || !meshHarnessFilterActive(ctx.client)) return page
  const sessions = page.sessions.filter((row) => meshSessionVisible(ctx.client, rowHarnessId(ctx, row)))
  const dropped = page.sessions.length - sessions.length
  return typeof page.totalCount === 'number'
    ? { ...page, sessions, totalCount: Math.max(0, page.totalCount - dropped) }
    : { ...page, sessions }
}

function createHandlers(host: PhoneMethodHost): Record<string, Handler> {
  return {
    'mcpApps.request': async (p, ctx) => {
      if (!ctx.client.clientSessionId.startsWith('phone:')) throw Object.assign(new Error('Authenticated phone required'), { code: 'forbidden' })
      const sessionId = text(p, 'sessionId')
      const path = sessionProjectPath(ctx, sessionId)
      if (!p.request || typeof p.request !== 'object' || Array.isArray(p.request)) throw new InvalidArgument('request is required')
      const request = p.request as McpAppDeviceRequest
      const controls = MCP_APP_CONTROL_OPERATIONS.has(request.operation)
      const assertControl = () => {
        if (!controls) return
        if (typeof p.leaseId !== 'string' || !p.leaseId || typeof p.generation !== 'string' || !p.generation) throw new InvalidArgument('leaseId and generation are required')
        ctx.leases.assertValid({ resource: { environmentId: ctx.identity.environmentId, sessionId }, leaseId: p.leaseId, generation: p.generation, holderClientId: ctx.client.clientSessionId })
      }
      assertControl()
      return (host.mcpAppsRequest ?? executeDeviceMcpAppRequest)(deviceMcpAppHostRequest(path, sessionId, request), { kind: 'mobile', deviceId: deviceOf(ctx), transport: transportOf(ctx) }, new AbortController().signal, target => {
        if (target.ref.sessionId !== sessionId || target.projectPath !== path) throw Object.assign(new Error('MCP App session mismatch'), { code: 'forbidden' })
        assertControl()
      })
    },
    'mcpApps.toolsSync': async (p, ctx) => {
      if (!ctx.client.clientSessionId.startsWith('phone:')) throw Object.assign(new Error('Authenticated phone required'), { code: 'forbidden' })
      const sessionId = text(p, 'sessionId')
      const path = sessionProjectPath(ctx, sessionId)
      const viewId = text(p, 'viewId')
      const deviceId = deviceOf(ctx)
      const { syncMcpAppSurfaceTools } = await import('../mcp-apps/app-tools-ipc')
      await syncMcpAppSurfaceTools({
        projectPath: path,
        sessionId,
        requester: { kind: 'mobile', deviceId, transport: transportOf(ctx) },
        senderKey: `mobile:${deviceId}`,
        viewId,
        messageId: optionalText(p, 'messageId'),
        tools: p.tools,
        push: (request) => {
          ctx.streams?.push({ type: 'client', event: { type: 'mcp_app_tool_request', ...request } })
        },
      })
      return { ok: true }
    },
    'mcpApps.toolsRespond': async (p, ctx) => {
      if (!ctx.client.clientSessionId.startsWith('phone:')) throw Object.assign(new Error('Authenticated phone required'), { code: 'forbidden' })
      if (!p.response || typeof p.response !== 'object' || Array.isArray(p.response)) throw new InvalidArgument('response is required')
      const { getMcpAppToolSurfaceBridge } = await import('../mcp-apps/app-tools-ipc')
      return { ok: getMcpAppToolSurfaceBridge().respond(`mobile:${deviceOf(ctx)}`, p.response as import('@superone/shared/mcp-app-tools').McpAppToolSurfaceResponse) }
    },
    'mcpApps.toolsForSend': async (p, ctx) => {
      if (!ctx.client.clientSessionId.startsWith('phone:')) throw Object.assign(new Error('Authenticated phone required'), { code: 'forbidden' })
      const sessionId = text(p, 'sessionId')
      const path = sessionProjectPath(ctx, sessionId)
      const { listMcpAppToolsForSend } = await import('../mcp-apps/app-tools-ipc')
      return { views: listMcpAppToolsForSend(path, sessionId) }
    },
    'session.attachment': (p, ctx) => {
      const sessionId = text(p, 'sessionId')
      sessionProjectPath(ctx, sessionId)
      if (!meshSessionVisible(ctx.client, ctx.sessions?.get(sessionId)?.harnessId)) {
        throw Object.assign(new Error('session not found'), { code: 'not_found' })
      }
      const attachment = host.agent.remoteAttachment(sessionId, text(p, 'messageId'), { attachmentId: optionalText(p, 'attachmentId'), name: optionalText(p, 'name') ?? '' })
      if (!attachment?.base64) throw Object.assign(new Error('That attachment is no longer available'), { code: 'not_found' })
      return { attachment }
    },
    'session.activity': (_p, ctx) => {
      const sessions = host.agent.remoteSessionActivity()
      if (!meshHarnessFilterActive(ctx.client)) return { sessions }
      return {
        sessions: sessions.filter((row) =>
          meshSessionVisible(ctx.client, rowHarnessId(ctx, row as { sessionId: string; provider?: string | null }))),
      }
    },
    'session.linkMetadata': async (p) => {
      const { readPhoneSessionLinkMetadata } = await import('./session-link-commands')
      return readPhoneSessionLinkMetadata(p.refs)
    },
    'session.linkResolve': async (p) => {
      const { readPhoneSessionLinkTarget } = await import('./session-link-commands')
      return readPhoneSessionLinkTarget(p.ref)
    },
    'environment.list': async (_p, ctx) => {
      const { readPhoneEnvironments } = await import('./session-link-commands')
      return readPhoneEnvironments(ctx.client.meshId ? ctx.mesh?.meshHome : undefined)
    },
    'environment.mentionTargets': async () => ({ targets: host.mentionTargets ? await host.mentionTargets() : [] }),
    // `hostEnvironmentId` is the node the phone's session runs on; absent is this desktop.
    'environment.agentMentionTargets': async (p) => {
      const hostEnvironmentId = typeof p.hostEnvironmentId === 'string' && p.hostEnvironmentId.trim() ? p.hostEnvironmentId.trim() : null
      const { listAgentMentionEnvironments } = await import('../session/agent-mention-environments')
      return { environments: await listAgentMentionEnvironments(hostEnvironmentId) }
    },

    'sessionList.page': async (p, ctx) => {
      const { readRemoteSessionList, sessionListPageNumber } = await import('./session-lists')
      const limit = sessionListPageNumber(p.limit, 'limit')
      const offset = sessionListPageNumber(p.offset, 'offset')
      return filterSessionListResult(ctx, readRemoteSessionList({ kind: 'page', projectPath: projectPath(ctx, text(p, 'projectId')), limit, offset }, host.sessions))
    },
    'sessionList.pinned': async (_p, ctx) => {
      const { readRemoteSessionList } = await import('./session-lists')
      return filterSessionListResult(ctx, readRemoteSessionList({ kind: 'pinned' }))
    },
    'sessionList.settled': async (p, ctx) => {
      const { readRemoteSessionList, sessionListPageNumber } = await import('./session-lists')
      return filterSessionListResult(ctx, readRemoteSessionList({
        kind: 'settled',
        projectPath: projectPath(ctx, text(p, 'projectId')),
        limit: sessionListPageNumber(p.limit, 'limit'),
        offset: sessionListPageNumber(p.offset, 'offset'),
      }, host.sessions))
    },
    'sessionList.search': async (p, ctx) => {
      const projectPaths = parseSessionSearchProjectPaths(p.projectPaths)
      if (projectPaths === null) throw new InvalidArgument('projectPaths must be a short list of paths')
      const { readRemoteSessionList, sessionListPageNumber } = await import('./session-lists')
      return filterSessionListResult(ctx, readRemoteSessionList({
        kind: 'search',
        query: phoneMethodOptionalText(p, 'query'),
        limit: sessionListPageNumber(p.limit, 'limit'),
        projectPaths,
        matchTags: p.matchTags === true,
      }))
    },
    'sessionList.find': async (p, ctx) => {
      const { readRemoteSessionList } = await import('./session-lists')
      const found = readRemoteSessionList({ kind: 'find', sessionId: text(p, 'sessionId') })
      if (found.session && !meshSessionVisible(ctx.client, rowHarnessId(ctx, found.session))) {
        return { session: null }
      }
      return found
    },

    // Composer catalogs.
    'harness.systemInfo': (p, ctx) =>
      host.agent.remoteSystemInfo(
        projectPath(ctx, text(p, 'projectId')),
        text(p, 'harnessId') as HarnessId,
        p.force === true,
        optionalText(p, 'acpAgentId') ?? null,
      ),
    'harness.projectResources': (p, ctx) =>
      host.agent.remoteProjectResources(projectPath(ctx, text(p, 'projectId')), text(p, 'harnessId') as HarnessId),
    'harness.options': async (_p, ctx) => {
      const result = await host.agent.remoteHarnessOptions()
      if (!meshHarnessFilterActive(ctx.client)) return result
      return {
        options: result.options.filter((option) => meshSessionVisible(ctx.client, option.provider)),
      }
    },
    'harness.usage': (p, ctx) => host.agent.remoteUsage({
      projectPath: projectPath(ctx, text(p, 'projectId')),
      provider: text(p, 'harnessId') as HarnessId,
      sessionId: optionalText(p, 'sessionId') ?? null,
      apiProviderId: optionalText(p, 'apiProviderId') ?? null,
      acpAgentId: optionalText(p, 'acpAgentId') ?? null,
      force: p.force === true,
    }),
    'workspace.mentionCatalog': async (p, ctx) => {
      const { readMentionCatalog } = await import('../agent/remote-mention-search')
      return readMentionCatalog(projectPath(ctx, text(p, 'projectId')))
    },
    'workspace.searchMentions': (p, ctx) =>
      host.agent.remoteSearchMentions(projectPath(ctx, text(p, 'projectId')), typeof p.query === 'string' ? p.query : '', {
        sessionId: optionalText(p, 'sessionId'),
        worktreePath: optionalText(p, 'worktreePath'),
        scopeDir: optionalText(p, 'scopeDir'),
        additionalDirs: Array.isArray(p.additionalDirs) ? (p.additionalDirs as string[]) : undefined,
        iconsById: p.iconsById === true,
      }),
    'workspace.mentionIcons': async (p) => {
      const { lookupMentionIcons } = await import('../agent/remote-mention-icons')
      return { icons: lookupMentionIcons(Array.isArray(p.ids) ? (p.ids as string[]) : []) }
    },
    'mcp.searchMentions': (p, ctx) => {
      const sessionId = text(p, 'sessionId')
      return host.agent.remoteSearchMcpMentions(sessionProjectPath(ctx, sessionId), sessionId, typeof p.query === 'string' ? p.query : '')
    },
    'mcp.readMentions': (p, ctx) => {
      const sessionId = text(p, 'sessionId')
      const targets = Array.isArray(p.targets) ? (p.targets as Array<{ server: string; uri: string }>) : []
      return host.agent.remoteReadMcpMentions(sessionProjectPath(ctx, sessionId), sessionId, targets)
    },
    // Live status of the project's running servers; `mcp.list` is their config.
    'mcp.status': (p, ctx) => host.agent.remoteMcpServers(projectPath(ctx, text(p, 'projectId'))),
    'mcp.icons': async (p, ctx) => {
      const { collectMcpServerIconMap, probeMcpIconsForAllHarnesses } = await import('../mcp/mcp-server-icons')
      const projectId = optionalText(p, 'projectId')
      void probeMcpIconsForAllHarnesses(projectId ? projectPath(ctx, projectId) : '')
      return { icons: await collectMcpServerIconMap() }
    },
    'media.listProviders': async () => {
      const { getMediaProviderStatuses } = await import('../media-gen/settings-service')
      // Labels only: the phone names params with these, it never configures providers.
      const providers = (await getMediaProviderStatuses()).map(({ id, label, providerLabel, models }) => ({
        id, label, ...(providerLabel ? { providerLabel } : {}), models,
      }))
      return { providers }
    },
    'environment.favicon': async (p) => {
      const { resolveFavicon } = await import('../favicon')
      return { dataUrl: await resolveFavicon(text(p, 'url'), p.isDark === true) }
    },
    'git.searchGithub': async (p) => {
      // The same services the desktop add-project dialog uses.
      const { listGithubReposForOwner, listMyGithubRepos, searchGithubRepositories } = await import('../plugins-service')
      if (p.mode === 'mine') return listMyGithubRepos(typeof p.page === 'number' ? p.page : 1, 20)
      if (p.mode === 'owner') return { repos: await listGithubReposForOwner(optionalText(p, 'value') ?? '') }
      return { repos: await searchGithubRepositories(optionalText(p, 'value') ?? '') }
    },
    'git.defaultClonePath': async (p) => {
      const connectionId = await clonePathConnection(p)
      const { readAppSettings } = await import('../app-settings-service')
      const saved = readAppSettings().defaultClonePaths?.[connectionId]
      return { path: saved?.trim() ? saved.trim() : null }
    },
    'git.setDefaultClonePath': async (p) => {
      if (typeof p.path !== 'string') throw new InvalidArgument('path must be a string')
      const connectionId = await clonePathConnection(p)
      const { saveAppSettings } = await import('../app-settings-service')
      saveAppSettings({ defaultClonePaths: { [connectionId]: p.path.trim() } })
      return { ok: true }
    },
    'widget.saveTemplate': async (p, ctx) => {
      // The store the renderer's own dialog writes, so a phone's template is indistinguishable.
      const { allocateTemplateId, saveTemplate } = await import('../generative-ui/template-store')
      const { superoneHome } = await import('../superone-home')
      const input = p.input as Parameters<typeof saveTemplate>[1]
      const projectId = optionalText(p, 'projectId')
      const roots = { project: projectId ? projectPath(ctx, projectId) : undefined, user: superoneHome() }
      if (input.scope === 'project' && !roots.project) throw new InvalidArgument('no project open')
      const saved = saveTemplate(roots, { ...input, id: allocateTemplateId(roots, input.id, input.scope) })
      return { template: { id: saved.id, scope: saved.scope, version: saved.version } }
    },

    'files.read': (p, ctx) => {
      const input = fileInput(p)
      if (!input.sessionId) assertMeshFileAllowed(ctx, input.root ? join(input.root, input.path) : input.path)
      return host.agent.remoteReadFile({
        ...input,
        ...(typeof p.maxBytes === 'number' ? { maxBytes: p.maxBytes } : {}),
        ...(p.statOnly === true ? { statOnly: true } : {}),
        ...(p.preferInline === true ? { preferInline: true } : {}),
      }, { deviceId: deviceOf(ctx), transport: transportOf(ctx) })
    },
    'files.listDir': (p, ctx) => {
      const dirPath = typeof p.path === 'string' ? p.path : ''
      assertMeshFileAllowed(ctx, dirPath)
      return host.agent.remoteListDirectory(dirPath, {
        showHidden: p.showHidden === true,
        ignoreMode: p.ignoreMode === 'excluded-dirs' || p.ignoreMode === 'gitignore' ? p.ignoreMode : 'none',
      })
    },
    'files.mkdir': async (p, ctx) => {
      const parent = text(p, 'path')
      const name = text(p, 'name')
      assertMeshFileAllowed(ctx, join(parent, name))
      await host.agent.remoteCreateDirectory(parent, name)
      return { ok: true }
    },
    'files.videoPoster': (p, ctx) => {
      const input = fileInput(p)
      if (!input.sessionId) assertMeshFileAllowed(ctx, input.root ? join(input.root, input.path) : input.path)
      return host.agent.remoteVideoPoster(input)
    },
    'files.search': async (p, ctx) => {
      const { searchFiles } = await import('../agent/fuzzy-file-search')
      return { results: searchFiles([projectPath(ctx, text(p, 'projectId'))], text(p, 'query'), typeof p.limit === 'number' ? p.limit : 30) }
    },
    'files.upload': (p, ctx) => {
      const targetDir = optionalText(p, 'targetDir') ?? ''
      if (targetDir) assertMeshFileAllowed(ctx, targetDir)
      return host.agent.remoteUpload({
        uploadId: text(p, 'uploadId'),
        sessionId: optionalText(p, 'sessionId'),
        targetDir,
        ...(p.inputRequest && typeof p.inputRequest === 'object' ? { inputRequest: p.inputRequest as never } : {}),
        name: text(p, 'name'),
        mimeType: optionalText(p, 'mimeType') ?? 'application/octet-stream',
        size: typeof p.size === 'number' ? p.size : 0,
        inlineBase64: optionalText(p, 'inlineBase64'),
        transport: transportOf(ctx),
      })
    },
    'files.uploadComplete': (p) => host.agent.remoteUploadComplete(text(p, 'uploadId')),

    // Client-scoped: about the phone itself, served by its paired desktop only.
    'client.markSeen': (p, ctx) => {
      const sessionId = text(p, 'sessionId')
      sessionProjectPath(ctx, sessionId)
      host.agent.markRemoteSeen(sessionId)
      return { ok: true }
    },
    'client.markUnseen': (p, ctx) => {
      const sessionId = text(p, 'sessionId')
      sessionProjectPath(ctx, sessionId)
      host.agent.markRemoteUnseen(sessionId)
      return { ok: true }
    },
    'client.appendLog': async (p, ctx) => {
      const { appendMobileLog } = await import('./mobile-log')
      return { written: appendMobileLog(deviceOf(ctx), p.entries) }
    },
    'client.registerPush': (p, ctx) => {
      if (!host.registerPush) throw Object.assign(new Error('Pushes are unavailable on this desktop'), { code: 'failed_precondition' })
      const token = p.token === null ? null : text(p, 'token')
      if (token !== null && !isExpoPushToken(token)) throw new InvalidArgument('token must be an Expo push token')
      const route = optionalText(p, 'route')
      if (route && route.length > 200) throw new InvalidArgument('route is too long')
      return { registered: host.registerPush(deviceOf(ctx), token, route ?? null) }
    },
    'client.mintNodeCode': async (p) => {
      if (!host.desktopPair) throw new Error('Desktop pairing is unavailable')
      return host.desktopPair({ kind: 'mint', controllerName: text(p, 'controllerName') })
    },
    'client.pairNode': async (p) => {
      if (!host.desktopPair) throw new Error('Desktop pairing is unavailable')
      return host.desktopPair({ kind: 'pair', nodeCode: text(p, 'nodeCode'), nodeName: text(p, 'nodeName') })
    },
  }
}

/**
 * The desktop's methods for its phones beyond the shared families, as a
 * dispatcher extension: projections its window and the phone link already
 * build (session list pages, composer catalogs, mentions) and the
 * client-scoped methods.
 */
export function createPhoneMethods(host: PhoneMethodHost): { dispatch: RpcExtensionDispatch; methods: ReadonlySet<string> } {
  const sessionHandlers = host.sessions ? createPhoneSessionMethods(host.sessions) : {}
  const voiceHandlers = host.voice ? createPhoneVoiceMethods(host.voice) : {}
  const handlers = { ...createHandlers(host), ...sessionHandlers, ...voiceHandlers }
  const dispatch: RpcExtensionDispatch = async (method, payload, ctx): Promise<RpcResult | null> => {
    const handler = Object.hasOwn(handlers, method) ? handlers[method] : undefined
    if (!handler) return null
    const p = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const denied = requireScopes(ctx.client, phoneMethodScopes(method, (Object.hasOwn(sessionHandlers, method) && method !== 'session.getGoal' && method !== 'session.suggestedTaskLaunchOptions' && method !== 'composer.await') || (Object.hasOwn(voiceHandlers, method) && method !== 'session.voiceStatus'), p))
    if (denied) return denied
    try {
      return { result: await handler(p, ctx) }
    } catch (err) {
      return mapThrown(err)
    }
  }
  return { dispatch, methods: new Set(Object.keys(handlers)) }
}
