import { getConfigResourceServices } from './config-resource-services'
import { withMeshTargets } from '@superone/shared/environment/host-action-superone-descriptors'
import { meshActiveDomain } from '../node-host/mesh-domain-ref'
import { hostToolReach } from './host-tool-reach'
import { createEnvironmentArchiveTools } from './environment-archive-tools'
import { logToolFailure } from './tool-error-log'
import { enrichEntryReplyWithMemory } from '@superone/runtime/fs/entry-memory-enrichment'
import {
  BUILT_IN_SUPERONE_TOOL_DEFS,
  BUILT_IN_SUPERONE_TOOL_NAMES,
  type BuiltInSuperoneToolName,
  executeBuiltInSuperoneTool,
} from './superone-mcp-builtins'
import {
  executeBrowserTool,
  getBrowserToolDescriptors,
  isBrowserToolName,
} from './browser-mcp-tools'
import {
  executeComputerUseTool,
  getComputerUseToolDescriptors,
  isComputerUseEnabled,
  isComputerUseToolName,
} from '../computer-use/tools'
import {
  executeDeviceAgentTool,
  getDeviceAgentToolDescriptors,
  isDeviceAgentEnabled,
  isDeviceAgentToolName,
} from '../device-agent'
import {
  getSessionHost,
  getAppSettingsApplier,
  getTerminalToolDeps,
  isShownOnDesktop,
  shortensSessionWidgetResult,
  miniappToolDepsForSurface,
  mcpAppToolDepsForSurface,
  notifyDevAppReady,
} from './superone-mcp-server'
import type { SuperoneMcpToolDescriptor } from './superone-mcp-types'
import { HOST_ACTION_WIDGET_DESCRIPTORS, WIDGET_SAVE_DESCRIPTOR } from '@superone/shared/environment/host-action-widget-descriptors'
import {
  executeMiniappFixedTool,
  getMiniappFixedToolDescriptors,
} from './miniapp-mcp-tools'
import {
  executeMcpAppFixedTool,
  getMcpAppToolDescriptors,
  isMcpAppToolName,
} from './mcp-app-tools-mcp'
import {
  listWidgetTemplatesHandler,
  executeWidgetSaveTool,
  executeWidgetShowTool,
} from '../generative-ui/mcp-server'
import {
  CODEX_MANAGED_BROWSER_COMPUTER_DENIED_MESSAGE,
  isCodexBrowserAndComputerUseDenied,
} from '../codex/codex-managed-capability-policy'
import { abandonHeldDeliveries, collectArtifacts, takeArtifacts, takeHeldDeliveries, type ArtifactRef } from './artifact-registry'
import type { DeliveryHandle } from '../db/db-session-deliveries'
import { randomUUID } from 'node:crypto'
import { BOT_HOME_AGENT_TOOL_NAMES, BOT_HOME_WORK_TOOL_NAMES, BOT_SESSION_TOOL_NAMES, BOT_TOOL_NAMES } from './superone-mcp-builtin-defs'
import { isBotHomeWorkSession, isBotOwnSession, isMainBotHomeSession } from './bot-tool-registration'
import {
  BOT_HOME_DISABLED_SUGGEST_TASK_ERROR,
  BOT_HOME_DISABLED_WIDGET_SHOW_ERROR,
  isBotHomeExplicitSession,
} from './bot-home-tools'
import { memoryStoreForSession } from '../bots/bot-memory-store'
import { assertAndRecordActiveSessionToolEffect } from '../bots/bot-home-side-effects'
import { getBotService } from '../bots/bot-service'

const WIDGET_LIST_TEMPLATES_NAME = 'widget_list_templates'
const WIDGET_SHOW_NAME = 'widget_show'
const WIDGET_SAVE_NAME = 'widget_save'

export function listSuperoneMcpTools(sessionId: string): SuperoneMcpToolDescriptor[] {
  const browserAndComputerUseDenied = isCodexBrowserAndComputerUseDenied(sessionId)
  const botTools = isMainBotHomeSession(sessionId)
  const botSessionTools = isBotOwnSession(sessionId)
  const botHomeExplicit = isBotHomeExplicitSession(sessionId)
  const botHomeWorkTools = !botSessionTools && isBotHomeWorkSession(sessionId, getSessionHost()?.getSession(sessionId)?.projectPath)
  const tools = [
    ...BUILT_IN_SUPERONE_TOOL_DEFS.filter((tool) =>
      (botTools || !BOT_TOOL_NAMES.some((name) => name === tool.name))
      && (botHomeExplicit || !BOT_HOME_AGENT_TOOL_NAMES.some((name) => name === tool.name))
      && (!botHomeExplicit || tool.name !== 'session_suggest_task')
      && (
        botSessionTools
        || (botHomeWorkTools && BOT_HOME_WORK_TOOL_NAMES.some((name) => name === tool.name))
        || !BOT_SESSION_TOOL_NAMES.some((name) => name === tool.name)
      )),
    ...(browserAndComputerUseDenied ? [] : getBrowserToolDescriptors()),
    ...getMiniappFixedToolDescriptors() as SuperoneMcpToolDescriptor[],
    ...getMcpAppToolDescriptors(),
    ...(botHomeExplicit
      ? HOST_ACTION_WIDGET_DESCRIPTORS.filter((tool) => tool.name !== WIDGET_SHOW_NAME)
      : HOST_ACTION_WIDGET_DESCRIPTORS),
    WIDGET_SAVE_DESCRIPTOR,
  ]
  // Computer Use is opt-in (default off). P0 exposes the 6-tool contract only when enabled.
  if (!browserAndComputerUseDenied && isComputerUseEnabled()) {
    tools.push(...getComputerUseToolDescriptors())
  }
  // Gated on the platform, not on whether a device is booted: Codex snapshots
  // tools/list once per session, so a surface that appeared when a simulator boots
  // would stay missing for any session that started without one.
  if (isDeviceAgentEnabled()) {
    tools.push(...getDeviceAgentToolDescriptors())
  }
  // Mini-app tools are no longer listed per-app — fixed miniapp_list / miniapp_call only.
  void sessionId
  return meshActiveDomain() ? withMeshTargets(tools) : tools
}

/**
 * `executeSuperoneMcpTool` plus the artifact refs the call registered
 * (session-sync-zone.md §3). The Host Action executor uses this so it can push
 * a remote session's outputs to the node before the reply goes back; local
 * callers keep the plain result.
 */
const markedZoneOwners = new Set<string>()

export async function executeSuperoneMcpToolCollecting(
  sessionId: string,
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  connectionId?: string,
): Promise<{ result: Awaited<ReturnType<typeof executeSuperoneMcpTool>>; artifacts: ArtifactRef[]; held: Map<string, DeliveryHandle> }> {
  const callId = randomUUID()
  // Record which side owns this session's zone directory, so the reclaim sweep
  // can ask the right one whether the session still exists (§7). Once per
  // (session, connection) per process — the marker does not change after that.
  const ownerKey = `${sessionId}\u0000${connectionId ?? 'local'}`
  if (!markedZoneOwners.has(ownerKey)) {
    markedZoneOwners.add(ownerKey)
    void import('../environment/session-zone-reclaim')
      .then((m) => m.markZoneOwner(sessionId, connectionId && connectionId !== 'local' ? connectionId : null))
      .catch(() => markedZoneOwners.delete(ownerKey))
  }
  try {
    const result = await collectArtifacts(
      sessionId,
      callId,
      () => executeSuperoneMcpTool(sessionId, toolName, args, signal, connectionId),
      connectionId,
    )
    // Drain the held deliveries first, then the refs: the reply-selection is
    // handed the live handles so the worker can never take an undecided file in
    // the gap between here and the selection (E090-4).
    const held = takeHeldDeliveries(sessionId, callId)
    const artifacts = takeArtifacts(sessionId, callId)
    return { result, artifacts, held: new Map(held.filter((h) => h.deliveryId).map((h) => [h.deliveryId, h])) }
  } finally {
    // A call that threw after registering must not leave its scope behind. On
    // the success path both takes are empty — the caller already drained them
    // and owns the deliveries. Here they are not: this call OWNS its held rows,
    // so a thrown tool abandons them. The refs are only drained to free the
    // scope — a ref WITHOUT a held handle is an observation of someone else's
    // delivery (a page or background download the worker has not yet carried),
    // never this call's to abandon (E090-4).
    abandonHeldDeliveries(takeHeldDeliveries(sessionId, callId))
    takeArtifacts(sessionId, callId)
  }
}

/** Dispatch one tool call outside the McpServer instance (stdio bridge, DeepSeek, Host Actions). */
export function executeSuperoneMcpTool(
  sessionId: string,
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  connectionId?: string,
) {
  return logToolFailure(sessionId, toolName, async () => {
    try {
      const environmentId = isRemoteSessionCall(connectionId)
        ? (await import('../environment/environment-host')).getEnvironmentHost().environmentIdOf(connectionId!)
        : 'local'
      if (environmentId) assertAndRecordActiveSessionToolEffect(sessionId, toolName, args, environmentId)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { content: [{ type: 'text' as const, text: `Error: ${message}` }], isError: true }
    }
    return runSuperoneMcpTool(sessionId, toolName, args, signal, connectionId)
  })
}

function localMemoryPlatform(): string | undefined {
  if (process.platform === 'darwin') return 'macos'
  if (process.platform === 'win32') return 'windows'
  if (process.platform === 'linux') return 'linux'
  return undefined
}

/** A Host Action from a session hosted elsewhere: its shell is not on this machine. */
function isRemoteSessionCall(connectionId: string | undefined): boolean {
  return !!connectionId && connectionId !== 'local'
}

export async function enrichDesktopEntryToolReply<T extends { content: Array<{ type: string; text?: string }>; isError?: boolean }>(
  sessionId: string,
  toolName: string,
  args: Record<string, unknown>,
  reply: T,
  connectionId?: string,
  fallbackProjectPath?: string,
): Promise<T> {
  if (isRemoteSessionCall(connectionId)) return reply
  const session = getSessionHost()?.getSession(sessionId)
  const projectPath = session?.projectPath ?? fallbackProjectPath
  // A bot's store keys its scope from the session's cwd (a checkout); the machine store from the project.
  const isBot = !!getBotService()?.sessionBot(sessionId, projectPath)
  return enrichEntryReplyWithMemory(reply, {
    sessionId,
    toolName,
    args,
    store: memoryStoreForSession({ sessionId, projectPath, cwd: session?.cwd }),
    projectPath: isBot ? session?.cwd ?? projectPath : projectPath,
    fallbackPlatform: localMemoryPlatform(),
  })
}

async function runSuperoneMcpTool(
  sessionId: string,
  toolName: string,
  args: Record<string, unknown>,
  signal: AbortSignal | undefined,
  connectionId: string | undefined,
) {
  // A session on a node reaches this desktop only as far as its owner may (docs/features/bots.md §What a bot may reach of the user's).
  const reach = await hostToolReach(sessionId, toolName, args, connectionId)
  if (reach.reply) return reach.reply

  if (
    isCodexBrowserAndComputerUseDenied(sessionId)
    && (isBrowserToolName(toolName) || isComputerUseToolName(toolName))
  ) {
    return {
      content: [{ type: 'text' as const, text: CODEX_MANAGED_BROWSER_COMPUTER_DENIED_MESSAGE }],
      isError: true,
    }
  }

  if (isBrowserToolName(toolName)) {
    return enrichDesktopEntryToolReply(sessionId, toolName, args, await executeBrowserTool(sessionId, toolName, args), connectionId)
  }

  if (isComputerUseToolName(toolName)) {
    if (!isComputerUseEnabled()) {
      return {
        content: [{ type: 'text' as const, text: '[Error] Computer Use is disabled. Enable it before calling computer_* tools.' }],
        isError: true,
      }
    }
    return enrichDesktopEntryToolReply(sessionId, toolName, args, await executeComputerUseTool(sessionId, toolName, args, { signal }), connectionId)
  }

  if (isDeviceAgentToolName(toolName)) {
    if (!isDeviceAgentEnabled()) {
      return {
        content: [{ type: 'text' as const, text: '[Error] Touch-device control needs macOS with Xcode installed.' }],
        isError: true,
      }
    }
    return enrichDesktopEntryToolReply(sessionId, toolName, args, await executeDeviceAgentTool(sessionId, toolName, args, signal, isRemoteSessionCall(connectionId)), connectionId)
  }

  // The widget tools are listed among the built-ins but have no case there, so they are
  // dispatched first.
  // A bot saves widget templates into its own home, wherever its session runs.
  const ownTemplates = async (only?: string) => {
    const session = getSessionHost()?.getSession(sessionId)
    return (await import('../bots/bot-widget-templates')).botOwnTemplates(sessionId, connectionId, session?.cwd || session?.projectPath, only)
  }

  if (toolName === WIDGET_LIST_TEMPLATES_NAME) {
    const projectPath = getSessionHost()?.getSession(sessionId)?.projectPath
    return listWidgetTemplatesHandler({ projectPath, ownTemplates })
  }

  if (toolName === WIDGET_SAVE_NAME) {
    const projectPath = getSessionHost()?.getSession(sessionId)?.projectPath
    return executeWidgetSaveTool(args, { projectPath, ownTemplates })
  }

  if (toolName === WIDGET_SHOW_NAME || toolName === 'session_suggest_task') {
    let remoteEnvId: string | null = null
    if (isRemoteSessionCall(connectionId)) {
      const { getEnvironmentHost } = await import('../environment/environment-host')
      remoteEnvId = getEnvironmentHost().environmentIdOf(connectionId!)
      if (!remoteEnvId) return { content: [{ type: 'text' as const, text: '[Error] Remote session is unavailable.' }], isError: true }
    }
    if (isBotHomeExplicitSession(sessionId, remoteEnvId)) {
      const text = toolName === WIDGET_SHOW_NAME ? BOT_HOME_DISABLED_WIDGET_SHOW_ERROR : BOT_HOME_DISABLED_SUGGEST_TASK_ERROR
      return { content: [{ type: 'text' as const, text }], isError: true }
    }
  }

  if (toolName === WIDGET_SHOW_NAME) {
    const session = getSessionHost()?.getSession(sessionId)
    const projectPath = session?.projectPath
    return executeWidgetShowTool(args, {
      projectPath,
      sessionId,
      isShownOnDesktop: isShownOnDesktop(sessionId),
      shortensResult: shortensSessionWidgetResult(sessionId),
      ownTemplates,
      ...(reach.fileAllowed ? { fileAllowed: reach.fileAllowed } : {}),
      resolveSessionRoot: () => getSessionHost()?.getSession(sessionId)?.cwd || projectPath,
      // A remote Host Action has no local SessionManager entry; the previewer's
      // context comes from the owning node instead (inline-files-previewer.md §2.2).
      resolvePreviewerContext:
        connectionId && connectionId !== 'local' && !session
          ? async () => {
              const { resolveRemotePreviewerContext } = await import('../environment/files-previewer-context')
              return resolveRemotePreviewerContext(connectionId, sessionId)
            }
          : undefined,
    })
  }

  if (isMcpAppToolName(toolName)) {
    const mcpApp = executeMcpAppFixedTool(sessionId, toolName, args, mcpAppToolDepsForSurface(), signal, connectionId)
    if (mcpApp) return mcpApp
  }

  if ((BUILT_IN_SUPERONE_TOOL_NAMES as readonly string[]).includes(toolName)) {
    return executeBuiltInSuperoneTool(toolName as BuiltInSuperoneToolName, args, {
      ...createEnvironmentArchiveTools(sessionId, connectionId),
      notifyDevAppReady,
      sessionId,
      sessionHost: getSessionHost(),
      applyAppSettings: getAppSettingsApplier(),
      configServices: getConfigResourceServices(),
      terminals: getTerminalToolDeps(),
      signal,
    })
  }

  const miniapp = executeMiniappFixedTool(sessionId, toolName, args, miniappToolDepsForSurface())
  if (miniapp) return miniapp

  throw new Error(`Unknown SuperOne MCP tool: ${toolName}`)
}
