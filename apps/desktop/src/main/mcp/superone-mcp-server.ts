import { getConfigResourceServices } from './config-resource-services'
import { createEnvironmentArchiveTools } from './environment-archive-tools'
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { bindLocalCallScope } from './local-call-scope'
import { bindToolErrorLog } from './tool-error-log'
import { enrichDesktopEntryToolReply } from './superone-mcp-tool-surface'
import { McpServer, type RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { isMeshTargetedTool } from '@superone/shared/environment/host-action-superone-descriptors'
import { MESH_ENVIRONMENT_ID_DESCRIPTION } from '@superone/shared/environment/mesh-tool-schema'
import { meshActiveDomain } from '../node-host/mesh-domain-ref'
import { randomUUID } from 'crypto'
import { getCompatSession } from '../mcp-apps/compat-registry'
import { BrowserWindow } from 'electron'
import log from '../logger'
import { setJevRunHostEventResolver } from '../jev/run-events'
import type { MiniAppToolDefinition, MiniAppToolInterceptOpenRequest } from '@superone/shared/miniapp-types'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import type { OpenedTabPresentation } from '@superone/shared/layout-control'
import { browserAutomationCall } from '../browser/browser-automation-bridge'
import { currentHostActionConnection } from './artifact-registry'
import { botHomeForSession } from '../bots/bot-tools-scope'
import { getPreapprovedByPath } from '../miniapp/miniapp-packager'
import { trace } from '../agent/event-trace'
import {
  registerSuperoneTools,
  type BuiltInSuperoneToolDeps,
  type SessionTitleHost,
} from './superone-mcp-builtins'
import { registerWidgetTools } from '../generative-ui/mcp-server'
import { shortensWidgetResult } from '../generative-ui/widget-short-result'
import {
  clearBrowserToolHandlers,
  registerBrowserTools,
  setBrowserWebMcpHostEventResolver,
} from './browser-mcp-tools'
import { registerComputerUseTools } from '../computer-use/tools'
import {
  executeDeviceAgentTool,
  registerDeviceAgentTools,
  setDeviceAgentHostEventResolver,
} from '../device-agent'
import { computerUseQualifiedNames } from '../computer-use/harness-surface'
import { isBuiltInSuperoneToolQualified, MCP_SUPERONE_TOOL_PREFIX } from './superone-host-owned-tools'
import {
  setMiniappPreapproveLookup,
  shouldAutoAllowMiniappTool,
} from './miniapp-call-policy'
import {
  registerMiniappTools,
  type MiniappToolDeps,
} from './miniapp-mcp-tools'
import {
  registerMcpAppTools,
  type McpAppToolsMcpDeps,
} from './mcp-app-tools-mcp'

const TOOL_INTERCEPT_TIMEOUT_MS = 10_000

interface ProjectServerState {
  server: McpServer
  registeredTools: Map<string, RegisteredTool>
}

interface AppToolEntry {
  sessionId: string
  projectDir: string
  appId: string
  tools: MiniAppToolDefinition[]
}

function makeAppKey(sessionId: string, appId: string): string {
  return `${sessionId}::${appId}`
}

function makeProjectAppKey(projectDir: string, appId: string): string {
  return `${projectDir}::${appId}`
}

const sessionServers = new Map<string, Set<ProjectServerState>>()
const appToolDefs = new Map<string, AppToolEntry>()
const appTemplates = new Map<string, Record<string, string>>()
/** Keys: `appId::toolName`. */
const preapprovedTools = new Set<string>()

function isAppToolPreapproved(appId: string, toolName: string): boolean {
  return preapprovedTools.has(`${appId}::${toolName}`)
}

/** Runtime alwaysAllow / test helper. */
export function markAppToolPreapproved(appId: string, toolName: string): void {
  preapprovedTools.add(`${appId}::${toolName}`)
}

/** Test/export for executor preapprove checks. */
export function isAppToolPreapprovedForSession(appId: string, toolName: string): boolean {
  return isAppToolPreapproved(appId, toolName)
}

setMiniappPreapproveLookup({
  isAppToolPreapproved,
})

export function getAuthorizedAppsForSession(sessionId: string): Array<{
  appId: string
  tools: MiniAppToolDefinition[]
}> {
  const out: Array<{ appId: string; tools: MiniAppToolDefinition[] }> = []
  for (const entry of appToolDefs.values()) {
    if (entry.sessionId !== sessionId) continue
    out.push({ appId: entry.appId, tools: entry.tools })
  }
  return [...out, ...(getCompatSession(sessionId)?.catalog() ?? [])]
}

export function getAppToolEntryForSession(
  sessionId: string,
  appId: string,
): { projectDir: string; tools: MiniAppToolDefinition[] } | null {
  const compat = getCompatSession(sessionId)?.catalog().find(app => app.appId === appId)
  if (compat) return { projectDir: '', tools: compat.tools }
  const entry = appToolDefs.get(makeAppKey(sessionId, appId))
  if (!entry) return null
  return { projectDir: entry.projectDir, tools: entry.tools }
}

/**
 * Installed apps and the session grant, owned by the main process entry (the same
 * code the composer's @-mention and the app panel use). Set once at startup.
 */
export interface MiniAppCatalogPort {
  list(projectDir: string): Promise<Array<{ id: string; manifest: { tools?: MiniAppToolDefinition[] } }>>
  /** Returns the app ids whose tools were registered on the session. */
  authorize(appIds: string[], projectDir: string, sessionId: string, assertControl?: () => void): Promise<string[]>
}

let miniAppCatalog: MiniAppCatalogPort | null = null

export function setMiniAppCatalog(port: MiniAppCatalogPort | null): void {
  miniAppCatalog = port
}

/** Native session operations use the host's own catalog, after control admission. */
export async function authorizeMentionedMiniApps(appIds: string[], projectDir: string, sessionId: string, assertControl: () => void): Promise<string[]> {
  assertControl()
  const granted = await miniAppCatalog?.authorize(appIds, projectDir, sessionId, assertControl) ?? []
  assertControl()
  return granted
}

/** Mini-apps belong to the session's local project; a remote-node session has none here. */
function sessionProjectDir(sessionId: string): string | null {
  if (currentHostActionConnection() !== null) return null
  const session = getSessionHost()?.getSession(sessionId) as { projectPath?: string } | null | undefined
  return session?.projectPath || null
}

export function miniappToolDepsForSurface(): MiniappToolDeps {
  const resolveRoots = (sessionId: string): string[] => {
    const projectDir = sessionProjectDir(sessionId)
    const botHome = currentHostActionConnection() === null ? botHomeForSession(sessionId) : null
    const roots: string[] = []
    if (projectDir) roots.push(projectDir)
    if (botHome && botHome !== projectDir) roots.push(botHome)
    return roots
  }

  const resolveOwningProjectDir = async (sessionId: string, appId: string): Promise<string | null> => {
    const roots = resolveRoots(sessionId)
    if (roots.length === 0 || !miniAppCatalog) return null
    for (const root of roots) {
      const apps = await miniAppCatalog.list(root)
      if (apps.some((app) => app.id === appId)) return root
    }
    return roots[0] ?? null
  }

  return {
    getAuthorizedApps: getAuthorizedAppsForSession,
    getAppEntry: getAppToolEntryForSession,
    listInstalledApps: async (sessionId) => {
      const roots = resolveRoots(sessionId)
      if (roots.length === 0 || !miniAppCatalog) return []
      const seen = new Set<string>()
      const out: Array<{ appId: string; tools: MiniAppToolDefinition[] }> = []
      for (const root of roots) {
        const apps = await miniAppCatalog.list(root)
        for (const app of apps) {
          if (seen.has(app.id)) continue
          seen.add(app.id)
          out.push({ appId: app.id, tools: app.manifest.tools ?? [] })
        }
      }
      return out
    },
    authorizeApp: async (sessionId, appId) => {
      const owningDir = await resolveOwningProjectDir(sessionId, appId)
      if (!owningDir || !miniAppCatalog) return false
      return (await miniAppCatalog.authorize([appId], owningDir, sessionId)).includes(appId)
    },
    openAppView: async (sessionId, appId) => {
      const owningDir = await resolveOwningProjectDir(sessionId, appId)
      if (!owningDir) throw new Error('Mini-app UIs open only for sessions running on this desktop.')
      await miniAppCatalog?.authorize([appId], owningDir, sessionId)
      return await browserAutomationCall(sessionId, 'miniappOpen', { appId, projectDir: owningDir }) as {
        status: string
        tab: string
        name: string
        presentation: OpenedTabPresentation
      }
    },
    dispatchAppToolCall,
    dispatchCompatToolCall: async (sessionId, appId, tool, input) => {
      const compat = getCompatSession(sessionId)
      if (!compat?.catalog().some(app => app.appId === appId)) return null
      return compat.call(appId, tool, input)
    },
    isAppToolPreapproved,
    markAppToolPreapproved,
    getEmitHostEvent: (sessionId) => {
      const session = getSessionHost()?.getSession(sessionId)
      if (!session?.emitHostEvent) return null
      return (event) => session.emitHostEvent!(event)
    },
  }
}

export function mcpAppToolDepsForSurface(): McpAppToolsMcpDeps {
  return {
    resolvePermissionMode: async (sessionId, connectionId) => {
      if (connectionId === 'local') {
        const session = getSessionHost()?.getSession(sessionId) as { getCurrentPermissionMode?: () => string | null | undefined } | null | undefined
        return session?.getCurrentPermissionMode?.()
      }
      try {
        const { getEnvironmentHost } = await import('../environment/environment-host')
        const remote = await getEnvironmentHost().getSession(connectionId, sessionId) as { permissionMode?: string | null } | null
        return remote?.permissionMode
      } catch {
        return undefined
      }
    },
  }
}

interface PendingIntercept {
  resolve: (userInput: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | null
  sessionId: string
}
const pendingIntercepts = new Map<string, PendingIntercept>()

let getMainWindow: (() => BrowserWindow | null) | null = null

interface ToolSyncCallbacks {
  toolsChanged: (sessionId: string) => void
}

let toolSync: ToolSyncCallbacks | null = null

export function setToolSyncCallbacks(callbacks: ToolSyncCallbacks | null): void {
  toolSync = callbacks
}

const toolsChangedListeners = new Set<(sessionId: string) => void>()

/**
 * Subscribe to per-session tool-set changes. Used by the Codex path to trigger a
 * `config/mcpServer/reload` so the agent picks up dynamically added/removed app
 * tools (Codex snapshots tools once per thread and ignores `tools/list_changed`).
 */
export function addToolsChangedListener(listener: (sessionId: string) => void): () => void {
  toolsChangedListeners.add(listener)
  return () => { toolsChangedListeners.delete(listener) }
}

function emitToolsChanged(sessionId: string): void {
  toolSync?.toolsChanged(sessionId)
  for (const listener of toolsChangedListeners) {
    try {
      listener(sessionId)
    } catch (err) {
      log.warn('[superone-mcp] toolsChanged listener error: %s', err instanceof Error ? err.message : String(err))
    }
  }
}

/**
 * Push a tools/list_changed notification for a session's SuperOne MCP surface
 * (stdio bridge for ACP/Codex + in-process listeners). Used when experimental
 * collaboration tools are toggled so existing runtimes re-list without restart.
 */
export function notifySessionToolsChanged(sessionId: string): void {
  emitToolsChanged(sessionId)
  const states = sessionServers.get(sessionId)
  if (!states) return
  for (const state of states) {
    if (state.server.isConnected()) {
      try {
        state.server.sendToolListChanged()
      } catch (err) {
        log.debug(
          '[superone-mcp] sendToolListChanged failed sid=%s: %s',
          sessionId,
          err instanceof Error ? err.message : String(err),
        )
      }
    }
  }
}

export function initSuperoneMcpServer(windowGetter: () => BrowserWindow | null): void {
  getMainWindow = windowGetter
}

let sessionHostProvider: (() => SessionTitleHost | null) | null = null

export function setSessionHostProvider(provider: (() => SessionTitleHost | null) | null): void {
  sessionHostProvider = provider
  setBrowserWebMcpHostEventResolver((sessionId) => {
    const session = sessionHostProvider?.()?.getSession(sessionId)
    if (!session?.emitHostEvent) return null
    return (event) => session.emitHostEvent!(event)
  })
  // The `*_run` loops report each action they take so the chat can show the run
  // as what it did; same one-way dependency as the two resolvers around it.
  setJevRunHostEventResolver((sessionId) => {
    const session = sessionHostProvider?.()?.getSession(sessionId)
    if (!session?.emitHostEvent) return null
    return (event) => session.emitHostEvent!(event)
  })
  // device_request_control prompts the user from inside its executor, which lives a
  // layer below this one. Handing it the resolver here — rather than letting it
  // import getSessionHost — keeps that dependency pointing one way.
  setDeviceAgentHostEventResolver((sessionId) => {
    const session = sessionHostProvider?.()?.getSession(sessionId)
    if (!session?.emitHostEvent) return null
    return (event) => session.emitHostEvent!(event)
  })
}

export function getSessionHost(): SessionTitleHost | null {
  return sessionHostProvider?.() ?? null
}

/** `widget_show`'s ready gate applies only while a desktop view draws the session. */
export function isShownOnDesktop(sessionId: string): () => boolean {
  return () => getSessionHost()?.isSessionForeground?.(sessionId) ?? false
}

/** `widget_show`'s short result follows the harness of this session as it is when the call runs. */
export function shortensSessionWidgetResult(sessionId: string): () => boolean {
  return shortensWidgetResult(() => getSessionHost()?.getSession(sessionId)?.harnessId)
}

type AppSettingsApplier = BuiltInSuperoneToolDeps['applyAppSettings']

let appSettingsApplier: AppSettingsApplier | null = null

export function setAppSettingsApplier(applier: AppSettingsApplier | null): void {
  appSettingsApplier = applier
}

export function getAppSettingsApplier(): AppSettingsApplier {
  return appSettingsApplier ?? (() => { throw new Error('App settings applier is not registered') })
}

type TerminalToolDeps = NonNullable<BuiltInSuperoneToolDeps['terminals']>

let terminalToolDeps: TerminalToolDeps | null = null

/** The PTY host the `terminal_*` tools drive; `null` leaves them reporting unavailable. */
export function setTerminalToolDeps(deps: TerminalToolDeps | null): void {
  terminalToolDeps = deps
}

export function getTerminalToolDeps(): TerminalToolDeps | undefined {
  return terminalToolDeps ?? undefined
}

export function notifyDevAppReady(projectDir: string, appId: string): void {
  const win = getMainWindow?.()
  if (win && !win.isDestroyed()) {
    win.webContents.send(AgentIpcChannels.MINIAPP_DEV_APP_READY, projectDir, appId)
  }
}

/** Host-owned SuperOne tools — single source: superone-host-owned-tools.ts */
export function isBuiltInSuperoneTool(qualifiedName: string): boolean {
  return isBuiltInSuperoneToolQualified(qualifiedName)
}

/** Test/debug: full set of SuperOne-owned computer tool qualified names. */
export function listComputerUseQualifiedNames(): string[] {
  return computerUseQualifiedNames()
}

const ENTRY_MEMORY_TOOLS = new Set(['browser_tabs', 'computer_apps', 'device_boot', 'device_request_control'])

function bindEntryMemoryEnrichment(server: McpServer, sessionId: string, projectPath?: string): void {
  const originalRegister = server.registerTool.bind(server) as (...args: unknown[]) => RegisteredTool
  ;(server as unknown as { registerTool: (...args: unknown[]) => RegisteredTool }).registerTool = (...args: unknown[]) => {
    const name = args[0]
    const cbIndex = args.length - 1
    const cb = args[cbIndex]
    if (typeof name === 'string' && ENTRY_MEMORY_TOOLS.has(name) && typeof cb === 'function') {
      const wrapped = async (toolArgs: unknown, extra: unknown) => {
        const reply = await (cb as (a: unknown, e: unknown) => Promise<{ content: Array<{ type: string; text?: string }>; isError?: boolean }>)(toolArgs, extra)
        const record = toolArgs && typeof toolArgs === 'object' && !Array.isArray(toolArgs) ? toolArgs as Record<string, unknown> : {}
        return enrichDesktopEntryToolReply(sessionId, name, record, reply, currentHostActionConnection() ?? undefined, projectPath)
      }
      return originalRegister(...args.slice(0, cbIndex), wrapped)
    }
    return originalRegister(...args)
  }
}

/**
 * While the mesh setting is on and this desktop is in a mesh, each
 * mesh-targeted tool takes the `environmentId` member selector, as
 * `listSuperoneMcpTools` lists it. Otherwise registration is untouched.
 */
function bindMeshTargetSchemas(server: McpServer): void {
  if (!meshActiveDomain()) return
  const originalRegister = server.registerTool.bind(server) as (...args: unknown[]) => RegisteredTool
  ;(server as unknown as { registerTool: (...args: unknown[]) => RegisteredTool }).registerTool = (...args: unknown[]) => {
    const [name, config] = args
    const inputSchema = config && typeof config === 'object' ? (config as { inputSchema?: unknown }).inputSchema : undefined
    // A raw shape only: a zod schema object carries `_zod` / `_def`.
    const shape = inputSchema && typeof inputSchema === 'object' && !('_zod' in inputSchema) && !('_def' in inputSchema)
      ? inputSchema as Record<string, unknown>
      : null
    if (typeof name === 'string' && isMeshTargetedTool(name) && shape && !('environmentId' in shape)) {
      const environmentId = z.string().optional().describe(MESH_ENVIRONMENT_ID_DESCRIPTION)
      return originalRegister(name, { ...(config as object), inputSchema: { ...shape, environmentId } }, ...args.slice(2))
    }
    return originalRegister(...args)
  }
}

export function createSuperoneMcpServer(sessionId: string, projectPath?: string): McpSdkServerConfigWithInstance {
  const server = new McpServer({ name: 'superone', version: '1.0.0' })
  // Before a single tool is registered: every call through this instance — SDK,
  // HTTP, or a tool registered later — runs as a known local call unless a Host
  // Action has already opened a scope naming its node (§7).
  bindLocalCallScope(server, sessionId)
  bindToolErrorLog(server, sessionId)
  bindEntryMemoryEnrichment(server, sessionId, projectPath)
  bindMeshTargetSchemas(server)
  registerSuperoneTools(server, {
    ...createEnvironmentArchiveTools(sessionId),
    notifyDevAppReady,
    sessionId,
    sessionHost: getSessionHost(),
    applyAppSettings: getAppSettingsApplier(),
    configServices: getConfigResourceServices(),
    terminals: getTerminalToolDeps(),
  })
  registerWidgetTools(server, {
    projectPath,
    sessionId,
    isShownOnDesktop: isShownOnDesktop(sessionId),
    shortensResult: shortensSessionWidgetResult(sessionId),
    // A bot saves widget templates into its own home (bots/bot-widget-templates.ts).
    ownTemplates: async (only) => (await import('../bots/bot-widget-templates')).botOwnTemplates(sessionId, undefined, getSessionHost()?.getSession(sessionId)?.cwd || projectPath, only),
    resolveSessionRoot: () => getSessionHost()?.getSession(sessionId)?.cwd || projectPath,
  })
  registerBrowserTools(server, sessionId)
  // Opt-in desktop Computer Use (coordinate/AX fallback tier). Gated by settings.
  registerComputerUseTools(server, sessionId)
  registerDeviceAgentTools(server, sessionId, executeDeviceAgentTool)
  // Fixed mini-app surface — no per-app dynamic MCP tools.
  registerMiniappTools(server, sessionId, miniappToolDepsForSurface())
  registerMcpAppTools(server, sessionId, mcpAppToolDepsForSurface())
  const state: ProjectServerState = { server, registeredTools: new Map() }

  let set = sessionServers.get(sessionId)
  if (!set) {
    set = new Set()
    sessionServers.set(sessionId, set)
  }
  set.add(state)

  const innerServer = (server as unknown as { server?: { onclose?: () => void } }).server
  if (innerServer) {
    const previousOnclose = innerServer.onclose
    innerServer.onclose = () => {
      previousOnclose?.()
      const current = sessionServers.get(sessionId)
      if (current) {
        current.delete(state)
        if (current.size === 0) sessionServers.delete(sessionId)
      }
      log.debug('[superone-mcp] disposed instance for sessionId=%s (remaining=%d)', sessionId, current?.size ?? 0)
    }
  }

  log.debug('[superone-mcp] created instance for sessionId=%s (total=%d)', sessionId, set.size)
  return { type: 'sdk' as const, name: 'superone', instance: server } as unknown as McpSdkServerConfigWithInstance
}

export function disposeSuperoneMcpServer(sessionId: string): void {
  sessionServers.delete(sessionId)
  clearBrowserToolHandlers(sessionId)
  // Do not clear the browser-tool surface lock here. This function also runs
  // when Computer Use is toggled (MCP rebuild for a still-live session).
  log.debug('[superone-mcp] disposed all instances for sessionId=%s', sessionId)
}

type AppToolExecutor = (
  projectDir: string,
  appId: string,
  toolName: string,
  args: Record<string, unknown>,
  /** The invoking session, handed to the tool handler as trusted context. */
  sessionId: string,
) => Promise<unknown>

let appToolExecutor: AppToolExecutor | null = null

export function setAppToolExecutor(executor: AppToolExecutor): void {
  appToolExecutor = executor
}

function executeInMiniAppHost(
  projectDir: string,
  appId: string,
  toolName: string,
  args: Record<string, unknown>,
  sessionId: string,
): Promise<unknown> {
  if (!appToolExecutor) throw new Error('Mini-app MiniApp Host is unavailable')
  return appToolExecutor(projectDir, appId, toolName, args, sessionId)
}

/** Sessions in `projectDir` where `appId` is authorized — the trusted owners of its forms. */
export function sessionsAuthorizingApp(projectDir: string, appId: string): string[] {
  return [...appToolDefs.values()]
    .filter(entry => entry.projectDir === projectDir && entry.appId === appId)
    .map(entry => entry.sessionId)
}

/**
 * Cache which mini-apps (and their tool manifests) are authorized for a session.
 * Does NOT mutate the MCP tool list — that surface is the fixed miniapp_list /
 * miniapp_call pair. Agents discover tools via miniapp_list.
 */
export function registerAppTools(
  sessionId: string,
  projectDir: string,
  appId: string,
  tools: MiniAppToolDefinition[],
): void {
  const key = makeAppKey(sessionId, appId)
  log.debug('[superone-mcp] registerAppTools sessionId=%s projectDir=%s appId=%s tools=%d',
    sessionId, projectDir, appId, tools.length)
  appToolDefs.set(key, { sessionId, projectDir, appId, tools })
  log.info(
    '[superone-mcp] authorized mini-app sessionId=%s appId=%s tools=%d (fixed MCP surface)',
    sessionId,
    appId,
    tools.length,
  )
}

export async function loadPreapprovedTools(
  appId: string,
  basePath: string,
): Promise<void> {
  const tools = await getPreapprovedByPath(basePath)
  for (const t of tools) {
    preapprovedTools.add(`${appId}::${t}`)
  }
}

export function updatePreapprovedTools(appId: string, tools: string[]): void {
  const appPrefix = `${appId}::`
  for (const name of [...preapprovedTools]) {
    if (name.startsWith(appPrefix)) preapprovedTools.delete(name)
  }
  for (const t of tools) {
    preapprovedTools.add(`${appPrefix}${t}`)
  }
}

/**
 * Args-aware preapproval for harness permission layers.
 *
 * - Legacy: `mcp__superone__<appId>__<tool>` matches preapprove by appId + tool
 * - Fixed: `mcp__superone__miniapp_call` checks input.appId + input.tool
 * - `miniapp_list` is always allow (via policy), not preapproved
 *
 * Pass tool call `input` whenever available so miniapp_call can resolve the real tool.
 */
export function isToolPreapproved(
  toolName: string,
  input: Record<string, unknown> = {},
): boolean {
  if (!toolName.startsWith(MCP_SUPERONE_TOOL_PREFIX)) return false
  return shouldAutoAllowMiniappTool(toolName, input)
}

export function unregisterAppTools(sessionId: string, appId: string): void {
  const key = makeAppKey(sessionId, appId)
  appToolDefs.delete(key)

  const appPrefix = `${appId}::`

  let stillOpen = false
  for (const e of appToolDefs.values()) {
    if (e.appId === appId) {
      stillOpen = true
      break
    }
  }
  if (!stillOpen) {
    for (const name of [...preapprovedTools]) {
      if (name.startsWith(appPrefix)) preapprovedTools.delete(name)
    }
  }

  log.info('[superone-mcp] unauthorized mini-app sessionId=%s appId=%s', sessionId, appId)
}

/**
 * Unregister all mini-app tools held by a given session. Used when a session
 * is destroyed (project close, /reset, session removal) — at that point the
 * agent owning these tool slots is going away so the entire authorization set
 * for this session is dropped at once. Returns the list of (projectDir, appId)
 * tuples that were cleaned up so callers can run side-effect cleanup
 * (templates, fs permissions) without having to iterate again.
 */
export function unregisterSessionAllApps(sessionId: string): Array<{ projectDir: string; appId: string }> {
  const targets: Array<{ projectDir: string; appId: string }> = []
  for (const entry of appToolDefs.values()) {
    if (entry.sessionId === sessionId) {
      targets.push({ projectDir: entry.projectDir, appId: entry.appId })
    }
  }
  for (const { appId } of targets) unregisterAppTools(sessionId, appId)
  return targets
}

/**
 * Unregister a specific app across all sessions that currently have it
 * authorized. Used when the app is being uninstalled — every active session
 * must drop the tools since the underlying code is going away.
 */
export function unregisterAppAcrossSessions(appId: string): string[] {
  const sessionIds: string[] = []
  for (const entry of appToolDefs.values()) {
    if (entry.appId === appId && !sessionIds.includes(entry.sessionId)) {
      sessionIds.push(entry.sessionId)
    }
  }
  for (const sid of sessionIds) unregisterAppTools(sid, appId)
  return sessionIds
}

/**
 * True if any session still has (projectDir, appId) authorized after recent
 * cleanup. Used to gate per-project resource teardown (templates, fs perms)
 * that's shared across sessions in the same project.
 */
export function isAppStillAuthorizedInProject(projectDir: string, appId: string): boolean {
  for (const entry of appToolDefs.values()) {
    if (entry.projectDir === projectDir && entry.appId === appId) return true
  }
  return false
}

export function isSessionAuthorizedForApp(sessionId: string, projectDir: string, appId: string): boolean {
  const entry = appToolDefs.get(makeAppKey(sessionId, appId))
  return !!entry && entry.projectDir === projectDir
}

export function clearSessionPendingCalls(sessionId: string): void {
  const clearedInterceptCallIds: string[] = []
  for (const [callId, p] of pendingIntercepts) {
    if (p.sessionId !== sessionId) continue
    if (p.timer) clearTimeout(p.timer)
    p.reject(new Error('Pending calls cleared for session'))
    pendingIntercepts.delete(callId)
    clearedInterceptCallIds.push(callId)
  }
  if (clearedInterceptCallIds.length > 0) {
    const win = getMainWindow?.()
    if (win && !win.isDestroyed()) {
      win.webContents.send(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_CLEAR, sessionId, clearedInterceptCallIds)
    }
  }
}

export function registerAppTemplates(projectDir: string, appId: string, templates: Record<string, string> | undefined): void {
  const key = makeProjectAppKey(projectDir, appId)
  if (templates && Object.keys(templates).length > 0) {
    appTemplates.set(key, templates)
  } else {
    appTemplates.delete(key)
  }
}

/**
 * A development app was reloaded: sessions that already hold it see its current
 * tools and templates without reopening it.
 */
export function refreshAppDefinitions(projectDir: string, appId: string, manifest: { tools?: MiniAppToolDefinition[]; templates?: Record<string, string> }): void {
  let held = false
  for (const entry of appToolDefs.values()) {
    if (entry.projectDir !== projectDir || entry.appId !== appId) continue
    entry.tools = manifest.tools ?? []
    held = true
  }
  if (held) registerAppTemplates(projectDir, appId, manifest.templates)
}

export function unregisterAppTemplates(projectDir: string, appId: string): void {
  appTemplates.delete(makeProjectAppKey(projectDir, appId))
}

function mergeInterceptInput(
  agentInput: Record<string, unknown>,
  userInput: Record<string, unknown>,
  strategy: 'shallow-merge' | 'replace',
): Record<string, unknown> {
  if (strategy === 'replace') return userInput
  return { ...agentInput, ...userInput }
}

function openInterceptRenderer(req: MiniAppToolInterceptOpenRequest, sessionId: string, timeoutMs: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        pendingIntercepts.delete(req.callId)
        reject(new Error(`Intercept timeout after ${timeoutMs}ms: ${req.toolName}`))
      }, timeoutMs)
    }
    pendingIntercepts.set(req.callId, { resolve, reject, timer, sessionId })
    const win = getMainWindow?.()
    if (!win || win.isDestroyed()) {
      if (timer) clearTimeout(timer)
      pendingIntercepts.delete(req.callId)
      reject(new Error('Main window not available'))
      return
    }
    try {
      win.webContents.send(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN, req)
    } catch (err) {
      if (timer) clearTimeout(timer)
      pendingIntercepts.delete(req.callId)
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

function settleIntercept(callId: string, outcome: { userInput: Record<string, unknown> } | { error: Error }): void {
  const p = pendingIntercepts.get(callId)
  if (!p) return
  if (p.timer) clearTimeout(p.timer)
  pendingIntercepts.delete(callId)
  if ('userInput' in outcome) p.resolve(outcome.userInput)
  else p.reject(outcome.error)
}

export function submitToolIntercept(callId: string, userInput: Record<string, unknown>): void {
  settleIntercept(callId, { userInput })
}

export function cancelToolIntercept(callId: string, reason?: string): void {
  settleIntercept(callId, { error: new Error(reason ?? 'user_cancelled') })
}

/** Execute a tool in the app's Node MiniApp Host, optionally after UI interception. */
export async function executeStandaloneTool(
  sessionId: string,
  appId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const key = makeAppKey(sessionId, appId)
  const defsEntry = appToolDefs.get(key)
  if (!defsEntry) {
    throw new Error(`App "${appId}" is not authorized in session "${sessionId}". This tool is no longer available.`)
  }
  const projectDir = defsEntry.projectDir
  const toolDef = defsEntry.tools.find((t) => t.name === toolName)
  const intercept = toolDef?.renderer?.intercept
  const callId = randomUUID()

  let finalInput = args
  if (intercept) {
    const templates = appTemplates.get(makeProjectAppKey(projectDir, appId))
    const templatePath = templates?.[intercept.template]
    if (!templatePath) {
      throw new Error(`Template "${intercept.template}" not found in manifest.templates`)
    }
    try {
      const timeoutMs = intercept.timeoutMs ?? TOOL_INTERCEPT_TIMEOUT_MS
      const userInput = await openInterceptRenderer({
        callId,
        appId,
        projectDir,
        toolName,
        agentInput: args,
        template: intercept.template,
        templatePath,
      }, sessionId, timeoutMs)
      finalInput = mergeInterceptInput(args, userInput, intercept.inputMerge ?? 'shallow-merge')
    } catch (err) {
      if (intercept.onCancel === 'resolve-empty') {
        return { cancelled: true, reason: err instanceof Error ? err.message : String(err) }
      }
      throw err
    }
  }

  return executeInMiniAppHost(projectDir, appId, toolName, finalInput, sessionId)
}

export async function executeAppTool(
  sessionId: string,
  appId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const key = makeAppKey(sessionId, appId)
  const defsEntry = appToolDefs.get(key)
  if (!defsEntry) {
    throw new Error(`App "${appId}" is not open in session "${sessionId}". This tool is no longer available.`)
  }
  const projectDir = defsEntry.projectDir

  log.debug('[superone-mcp] executeAppTool begin sessionId=%s projectDir=%s appId=%s toolName=%s', sessionId, projectDir, appId, toolName)
  const toolDef = defsEntry.tools.find((t) => t.name === toolName)
  const intercept = toolDef?.renderer?.intercept
  const callId = randomUUID()

  let finalInput = args
  if (intercept) {
    const templates = appTemplates.get(makeProjectAppKey(projectDir, appId))
    const templatePath = templates?.[intercept.template]
    if (!templatePath) {
      throw new Error(`Template "${intercept.template}" not found in manifest.templates`)
    }
    try {
      const timeoutMs = intercept.timeoutMs ?? TOOL_INTERCEPT_TIMEOUT_MS
      const userInput = await openInterceptRenderer({
        callId,
        appId,
        projectDir,
        toolName,
        agentInput: args,
        template: intercept.template,
        templatePath,
      }, sessionId, timeoutMs)
      finalInput = mergeInterceptInput(args, userInput, intercept.inputMerge ?? 'shallow-merge')
    } catch (err) {
      if (intercept.onCancel === 'resolve-empty') {
        return { cancelled: true, reason: err instanceof Error ? err.message : String(err) }
      }
      throw err
    }
  }

  return executeInMiniAppHost(projectDir, appId, toolName, finalInput, sessionId)
}

/**
 * Single entry point for executing a mini-app tool, shared by every harness.
 * Tool computation never depends on a mounted WebView.
 */
export async function dispatchAppToolCall(
  sessionId: string,
  projectDir: string,
  appId: string,
  toolName: string,
  isStandalone: boolean,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (isStandalone) {
    trace('miniapp.standalone', 'tool-dispatch', { appId, toolName, sessionId })
    const result = await executeStandaloneTool(sessionId, appId, toolName, args)
    trace('miniapp.standalone', 'tool-execute-done', { appId, toolName })
    return result
  }
  trace('miniapp.host', 'tool-execute-start', { appId, toolName })
  const result = await executeAppTool(sessionId, appId, toolName, args)
  trace('miniapp.host', 'tool-execute-done', { appId, toolName })
  return result
}

export function getAppToolDefs(): Map<string, AppToolEntry> {
  return appToolDefs
}
