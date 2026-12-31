/**
 * Host Action MCP tool surface (core).
 *
 * Transport-agnostic: both the loopback HTTP adapter and the Claude Agent SDK
 * in-process adapter register tools through this module.
 *
 * - Desktop-bound tools create Host Actions via `requestHostAction`.
 * - Node-local *_memory_* tools read/write the node user’s personal files.
 * - Node-local session_collab_* tools call CollaborationService in-process
 *   (no Host Action claim on the desktop).
 * - Node-local terminal_* tools drive this node's PTYs in-process.
 */

import { INTERACTION_MEMORY_TOOL_DEFS } from '@superone/shared/interaction-memory'
import { InteractionMemoryStore, executeInteractionMemoryTool } from '@superone/runtime/fs/interaction-memory'
import { enrichEntryReplyWithMemory } from '@superone/runtime/fs/entry-memory-enrichment'

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import {
  HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS,
  HOST_ACTION_TOOL_GROUPS,
  hostActionToolReply,
  isNodeLocalSuperoneTool,
  listHostActionSuperoneTools,
  type HostActionReplayPolicy,
  type HostActionToolReply,
  type HostActionTerminalResult,
} from '@superone/shared/environment'
import { supportsShortWidgetResult } from '@superone/shared/harness/harness-capabilities'
import { readWidgetShowArgs, widgetShowShortContent } from '@superone/shared/generative-ui/widget-data'
import type { SessionAgentProfile } from '@superone/shared/agent-types'
import { collabAgentDetail, collabAgentSummary, unknownCollabAgentMessage } from '@superone/shared/collab-agent-catalog'
import { SESSION_CLEANUP_HOST_ACTION_DEADLINE_MS } from '@superone/shared/session-cleanup'
import { HOST_ACTION_TERMINAL_DESCRIPTORS } from '@superone/shared/environment/host-action-terminal-descriptors'
import { HOST_ACTION_AUTOMATION_DESCRIPTORS } from '@superone/shared/environment/host-action-automation-descriptors'
import { HOST_ACTION_MINIAPP_DESCRIPTORS } from '@superone/shared/environment/host-action-miniapp-descriptors'
import { HOST_ACTION_SETUP_DESCRIPTORS } from '@superone/shared/environment/host-action-setup-descriptors'
import { HOST_ACTION_BOT_HOME_DESCRIPTORS, HOST_ACTION_BOT_NOTIFY_DESCRIPTORS } from '@superone/shared/environment/host-action-bot-descriptors'
import { withMeshTargets, type HostActionSuperoneToolDescriptor } from '@superone/shared/environment/host-action-superone-descriptors'
import { WIDGET_SAVE_DESCRIPTOR } from '@superone/shared/environment/host-action-widget-descriptors'
import type { SessionBotOwner } from '@superone/runtime/session'
import { executeSessionHostTool } from '@superone/runtime/mesh'
import { advertisedHostTools } from '@superone/runtime/mesh/target'
import { jsonSchemaToZodShape } from './json-schema-to-zod'
import { ForwardedReply, forwardExternalMailboxCollab, type ExternalMailboxLookup, type MailboxHostPort } from './collab-mailbox-forward'

export type { ExternalMailboxLookup, MailboxHostPort }

/** Public MCP server name harnesses attach as. */
export const HOST_ACTION_MCP_NAME = 'superone'

export type HostActionRequestFn = (input: {
  sessionId: string
  toolName: string
  toolGroup: string
  args: unknown
  replayPolicy: HostActionReplayPolicy
  deadlineMs?: number
  signal?: AbortSignal
}) => Promise<HostActionTerminalResult>

/** Node-local collab handlers (SessionRuntime CollaborationService). */
export interface NodeCollabToolHandlers {
  suggestTask?: (sessionId: string, args: unknown) => unknown | Promise<unknown>
  listAgents: (sessionId: string) => Promise<SessionAgentProfile[]> | SessionAgentProfile[]
  /** The controlling desktop's machines this session may launch on (`environments`), or one agent there. */
  listRemoteAgents?: (sessionId: string, args: unknown) => Promise<ForwardedReply>
  request: (
    sessionId: string,
    args: unknown,
    signal?: AbortSignal,
  ) => Promise<unknown>
  start: (sessionId: string, args: unknown) => Promise<unknown>
  send: (sessionId: string, args: unknown) => Promise<unknown>
  retrieve: (sessionId: string, args: unknown) => Promise<unknown>
  detach?: (sessionId: string, args: unknown) => Promise<unknown>
}

/** `work_session_answer` on this node; the reply's `status` says whether it is an error. */
export type NodeBotWorkHandler = (sessionId: string, args: unknown) => { status: string } & Record<string, unknown>

/** Node-local terminal_* handlers (this node's PTYs). */
export interface NodeTerminalToolHandlers {
  call(sessionId: string, toolName: string, args: unknown, signal?: AbortSignal): Promise<HostActionToolReply>
}

export interface NodeAutomationToolHandlers {
  call(sessionId: string, toolName: string, args: unknown, signal?: AbortSignal): Promise<HostActionToolReply>
}

export interface NodeMiniAppToolHandlers {
  call(sessionId: string, toolName: string, args: unknown, signal?: AbortSignal): Promise<HostActionToolReply>
}

export interface MeshToolAdvertisement {
  hostOffers: readonly string[]
  members: readonly { id: string; offers: readonly string[]; grantsHost: boolean }[]
}

export interface CreateHostActionMcpServerOptions {
  memory?: InteractionMemoryStore
  resolveActor?: (sessionId: string) => string | undefined
  /** Project directory this session is scoped to; isolates project-scoped memories. */
  resolveProjectPath?: (sessionId: string) => string | undefined
  collab?: NodeCollabToolHandlers
  /**
   * `work_session_answer` for a bot's own sessions: its work sessions run on
   * this node, so the node decides here instead of asking the desktop.
   */
  botWork?: NodeBotWorkHandler
  botToolsReload?: (sessionId: string, args: Record<string, unknown>) => Promise<unknown>
  /** Terminal tabs on this node; absent where the host has no PTY runtime. */
  terminal?: NodeTerminalToolHandlers
  automation?: NodeAutomationToolHandlers
  miniApp?: NodeMiniAppToolHandlers
  /**
   * Where another machine holds a session's mailbox: `parent` for a
   * collaboration child launched from there, `link` for a session linked from
   * there, `host` for a session that launched on another machine through its
   * controller; null when its mailbox is here. A `parent` or `link` session's
   * mailbox tools go to the controller as Host Actions and it launches nothing;
   * a `host` session's tools go there for its collaborators on other machines
   * and stay here for those on this node.
   */
  externalMailbox?: ExternalMailboxLookup
  /** Launching on another machine through the controlling desktop; absent where the node cannot. */
  mailboxHost?: MailboxHostPort
  /**
   * The bot a session belongs to (docs/features/bots.md §On a paired node).
   * A bot's own sessions get `notify_user` and the room tools, answered by the
   * desktop the bot lives on, and `work_session_answer`, answered here; a work
   * session and any other session do not.
   */
  resolveBotOwner?: (sessionId: string) => SessionBotOwner | null | undefined
  /** The harness running a session, read per call; decides whether `widget_show` replies are shortened. */
  resolveHarnessId?: (sessionId: string) => string | undefined
  mesh?: () => MeshToolAdvertisement | undefined
  nodeHome?: string
  useLocalHostTools?: (sessionId: string) => boolean
}

export interface RegisterHostActionToolsOptions {
  resolveHarnessId?: (sessionId: string) => string | undefined
  memory?: InteractionMemoryStore
  resolveProjectPath?: (sessionId: string) => string | undefined
  mesh?: MeshToolAdvertisement
  nodeHome?: string
  useLocalHostTools?: (sessionId: string) => boolean
  omitWidgetShow?: boolean
}

function toolResultJson(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    ...(isError ? { isError: true as const } : {}),
  }
}

function collabErrorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err)
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code ?? 'failed')
      : 'failed'
  return toolResultJson({ status: 'error', code, message }, true)
}

/** Kept for importers of the CLI module; the shape is shared with every node host. */
export const terminalToMcpContent = hostActionToolReply

/**
 * Create an McpServer with Host Action SuperOne tools + optional node-local collab.
 * Used by HTTP transport sessions and Claude SDK in-process adapters.
 */
export function createHostActionMcpServer(
  superoneSessionId: string,
  requestHostAction: HostActionRequestFn,
  opts?: CreateHostActionMcpServerOptions,
): McpServer {
  const server = new McpServer({ name: 'superone-host-action', version: '1.0.0' })
  const memory = opts?.memory ?? new InteractionMemoryStore()
  const mesh = opts?.mesh?.()
  const owner = opts?.resolveBotOwner?.(superoneSessionId)
  const isBotHome = owner?.role === 'home'
  registerHostActionTools(server, superoneSessionId, requestHostAction, {
    resolveHarnessId: opts?.resolveHarnessId,
    memory,
    resolveProjectPath: opts?.resolveProjectPath,
    mesh,
    nodeHome: opts?.nodeHome,
    useLocalHostTools: opts?.useLocalHostTools,
    omitWidgetShow: isBotHome,
  })
  const memoryFor = () => {
    const actor = opts?.resolveActor?.(superoneSessionId)
    const projectPath = opts?.resolveProjectPath?.(superoneSessionId)
    return memory.withContext({ actor, projectPath })
  }
  for (const def of INTERACTION_MEMORY_TOOL_DEFS) {
    server.registerTool(def.name, { description: def.description, inputSchema: jsonSchemaToZodShape(def.inputSchema) },
      (args, extra) => executeInteractionMemoryTool(def.name, args, memoryFor(), extra.signal))
  }
  if (opts?.terminal) registerNodeTerminalTools(server, superoneSessionId, opts.terminal, mesh !== undefined)
  if (opts?.automation) registerNodeAutomationTools(server, superoneSessionId, opts.automation, mesh !== undefined)
  if (opts?.miniApp) registerNodeMiniAppTools(server, superoneSessionId, opts.miniApp, mesh !== undefined)
  if (owner && owner.role !== 'work') {
    registerBotHostTools(server, superoneSessionId, requestHostAction)
    if (isBotHome) registerBotHomeExplicitHostTools(server, superoneSessionId, requestHostAction)
    if (opts?.botWork) registerBotWorkTool(server, superoneSessionId, opts.botWork)
    if (opts?.botToolsReload) registerBotToolsReloadTool(server, superoneSessionId, opts.botToolsReload)
  }
  if (owner) registerHostTool(server, superoneSessionId, requestHostAction, WIDGET_SAVE_DESCRIPTOR, 'unsafe')
  if (opts?.collab) {
    registerNodeCollabTools(
      server,
      superoneSessionId,
      opts.externalMailbox || opts.mailboxHost
        ? forwardExternalMailboxCollab(opts.collab, requestHostAction, opts.externalMailbox, opts.mailboxHost)
        : opts.collab,
      { omitSuggestTask: isBotHome },
    )
  }
  return server
}

/**
 * The desktop answers a remote session's `widget_show` in full; the node owns the harness,
 * so it shortens a successful `widget_code` reply when the harness keeps the call's
 * complete input. An unknown harness, a template call and an error stay as they are.
 */
function shortenWidgetShowReply(
  reply: ReturnType<typeof terminalToMcpContent>,
  args: unknown,
  harnessId: string | undefined,
): ReturnType<typeof terminalToMcpContent> {
  if (reply.isError || !supportsShortWidgetResult(harnessId)) return reply
  const record = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}
  const showArgs = readWidgetShowArgs(record)
  if (!showArgs.widget_code || showArgs.template) return reply
  return { content: widgetShowShortContent(showArgs) }
}

export function registerHostActionTools(
  server: McpServer,
  superoneSessionId: string,
  requestHostAction: HostActionRequestFn,
  opts?: RegisterHostActionToolsOptions,
): void {
  for (const tool of advertisedHostTools(listHostActionSuperoneTools(), opts?.mesh)) {
    if (isNodeLocalSuperoneTool(tool.name)) continue
    if (opts?.omitWidgetShow && tool.name === 'widget_show') continue
    const inputSchema = jsonSchemaToZodShape(tool.inputSchema)
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema,
        ...(tool._meta ? { _meta: tool._meta } : {}),
      },
      async (args, extra) => {
        const argsRecord = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}
        // In a mesh only: elsewhere a session with no controller keeps failing as before.
        if (
          opts?.mesh &&
          opts.nodeHome &&
          opts.useLocalHostTools?.(superoneSessionId) === true &&
          !argsRecord.environmentId &&
          (tool.name === 'read_manual' || tool.name === 'config_read')
        ) {
          const local = await executeSessionHostTool({
            nodeHome: opts.nodeHome,
            tool: tool.name,
            args: argsRecord,
          })
          if (!local.hostAction) {
            return local.ok ? toolResultJson(local.result) : toolResultJson({ error: local.error, code: local.code }, true)
          }
        }
        const terminal = await requestHostAction({
          sessionId: superoneSessionId,
          toolName: tool.name,
          toolGroup: tool.toolGroup,
          args: args ?? {},
          replayPolicy: tool.replayPolicy,
          ...(tool.name === 'session_cleanup' ? { deadlineMs: SESSION_CLEANUP_HOST_ACTION_DEADLINE_MS } : {}),
          signal: extra?.signal,
        })
        const reply = terminalToMcpContent(terminal)
        if (tool.name === 'widget_show') {
          return shortenWidgetShowReply(reply, args, opts?.resolveHarnessId?.(superoneSessionId))
        }
        const record = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}
        return enrichEntryReplyWithMemory(reply, {
          sessionId: superoneSessionId,
          toolName: tool.name,
          args: record,
          store: opts?.memory ?? new InteractionMemoryStore(),
          projectPath: opts?.resolveProjectPath?.(superoneSessionId),
        })
      },
    )
  }
}

/**
 * A bot's own tools that the desktop it lives on answers: `notify_user` goes
 * to the user's channels, and the rooms and their log are kept there. A
 * replayed notification or post arrives twice; a replayed read changes nothing.
 */
const BOT_HOST_TOOL_REPLAY: Record<string, HostActionReplayPolicy> = {
  notify_user: 'unsafe',
  room_send: 'unsafe',
  room_read: 'safe',
  bot_request_secret: 'unsafe',
}

function registerBotToolsReloadTool(
  server: McpServer,
  superoneSessionId: string,
  reload: (sessionId: string, args: Record<string, unknown>) => Promise<unknown>,
): void {
  const tool = HOST_ACTION_BOT_NOTIFY_DESCRIPTORS.find((def) => def.name === 'bot_tools_reload')
  if (!tool) return
  server.registerTool(tool.name, { description: tool.description, inputSchema: jsonSchemaToZodShape(tool.inputSchema) }, async (args) => {
    try {
      const reply = (await reload(superoneSessionId, (args ?? {}) as Record<string, unknown>)) as { ok?: boolean }
      return toolResultJson(reply, reply?.ok === false)
    } catch (err) {
      return collabErrorResult(err)
    }
  })
}

function registerBotWorkTool(server: McpServer, superoneSessionId: string, answer: NodeBotWorkHandler): void {
  const tool = HOST_ACTION_BOT_NOTIFY_DESCRIPTORS.find((def) => def.name === 'work_session_answer')!
  server.registerTool(tool.name, { description: tool.description, inputSchema: jsonSchemaToZodShape(tool.inputSchema) }, async (args) => {
    try {
      const reply = answer(superoneSessionId, args ?? {})
      return toolResultJson(reply, reply.status === 'error')
    } catch (err) {
      return collabErrorResult(err)
    }
  })
}

const BOT_HOME_EXPLICIT_REPLAY: Record<string, HostActionReplayPolicy> = {
  bot_home_read: 'safe',
  bot_home_post: 'unsafe',
  bot_session_list: 'safe',
  bot_session_read: 'safe',
  bot_session_handoff: 'unsafe',
}

function registerBotHomeExplicitHostTools(server: McpServer, superoneSessionId: string, requestHostAction: HostActionRequestFn): void {
  for (const tool of HOST_ACTION_BOT_HOME_DESCRIPTORS) {
    const replayPolicy = BOT_HOME_EXPLICIT_REPLAY[tool.name]
    if (replayPolicy) registerHostTool(server, superoneSessionId, requestHostAction, tool, replayPolicy)
  }
}

function registerBotHostTools(server: McpServer, superoneSessionId: string, requestHostAction: HostActionRequestFn): void {
  for (const tool of HOST_ACTION_BOT_NOTIFY_DESCRIPTORS) {
    const replayPolicy = BOT_HOST_TOOL_REPLAY[tool.name]
    if (replayPolicy) registerHostTool(server, superoneSessionId, requestHostAction, tool, replayPolicy)
  }
}

/** A tool of a bot's session that the desktop answers as a Host Action. */
function registerHostTool(
  server: McpServer,
  superoneSessionId: string,
  requestHostAction: HostActionRequestFn,
  tool: HostActionSuperoneToolDescriptor,
  replayPolicy: HostActionReplayPolicy,
): void {
  server.registerTool(
    tool.name,
    { description: tool.description, inputSchema: jsonSchemaToZodShape(tool.inputSchema) },
    async (args, extra) => hostActionToolReply(await requestHostAction({
      sessionId: superoneSessionId,
      toolName: tool.name,
      toolGroup: HOST_ACTION_TOOL_GROUPS.superone,
      args: args ?? {},
      replayPolicy,
      signal: extra?.signal,
    })),
  )
}

/**
 * Register terminal_* as in-process tools: the tabs are PTYs on this node, so
 * the call never becomes a Host Action on the controlling desktop.
 */
export function registerNodeTerminalTools(
  server: McpServer,
  superoneSessionId: string,
  terminal: NodeTerminalToolHandlers,
  inMesh = false,
): void {
  for (const descriptor of inMesh ? withMeshTargets(HOST_ACTION_TERMINAL_DESCRIPTORS) : HOST_ACTION_TERMINAL_DESCRIPTORS) {
    server.registerTool(
      descriptor.name,
      { description: descriptor.description, inputSchema: jsonSchemaToZodShape(descriptor.inputSchema) },
      (args, extra) => terminal.call(superoneSessionId, descriptor.name, args ?? {}, extra?.signal),
    )
  }
}

export function registerNodeAutomationTools(
  server: McpServer,
  superoneSessionId: string,
  automation: NodeAutomationToolHandlers,
  inMesh = false,
): void {
  for (const descriptor of inMesh ? withMeshTargets(HOST_ACTION_AUTOMATION_DESCRIPTORS) : HOST_ACTION_AUTOMATION_DESCRIPTORS) {
    server.registerTool(
      descriptor.name,
      { description: descriptor.description, inputSchema: jsonSchemaToZodShape(descriptor.inputSchema) },
      (args, extra) => automation.call(superoneSessionId, descriptor.name, args ?? {}, extra?.signal),
    )
  }
}

const MINIAPP_DEV_TOOL_NAMES = new Set([
  'miniapp_dev_setup',
  'miniapp_dev_register',
  'miniapp_dev_pack',
  'miniapp_dev_update_types',
  'miniapp_dev_preview',
  'miniapp_dev_reload',
])

export function registerNodeMiniAppTools(
  server: McpServer,
  superoneSessionId: string,
  miniApp: NodeMiniAppToolHandlers,
  inMesh = false,
): void {
  const descriptors = [
    ...HOST_ACTION_MINIAPP_DESCRIPTORS,
    ...HOST_ACTION_SETUP_DESCRIPTORS.filter((d) => MINIAPP_DEV_TOOL_NAMES.has(d.name)),
  ]
  for (const descriptor of inMesh ? withMeshTargets(descriptors) : descriptors) {
    server.registerTool(
      descriptor.name,
      { description: descriptor.description, inputSchema: jsonSchemaToZodShape(descriptor.inputSchema) },
      (args, extra) => miniApp.call(superoneSessionId, descriptor.name, args ?? {}, extra?.signal),
    )
  }
}

/** The `environments` of the controller's agent list; nothing when it refused. */
function forwardedEnvironments(forwarded: ForwardedReply): unknown[] | undefined {
  const text = forwarded.reply.content?.[0]
  if (forwarded.reply.isError || text?.type !== 'text') return undefined
  try {
    const environments = (JSON.parse(text.text) as { environments?: unknown }).environments
    return Array.isArray(environments) ? environments : undefined
  } catch {
    return undefined
  }
}

function collabDescriptor(name: string): {
  description: string
  inputSchema: Record<string, unknown>
} {
  const d = HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS.find((x) => x.name === name)
  return {
    description: d?.description ?? name,
    inputSchema: d?.inputSchema ?? { type: 'object', properties: {} },
  }
}

/**
 * Register session_collab_* as in-process tools (node SessionRuntime).
 * Collaboration is always available; user approval still gates child launches.
 */
export function registerNodeCollabTools(
  server: McpServer,
  superoneSessionId: string,
  collab: NodeCollabToolHandlers,
  opts?: { omitSuggestTask?: boolean },
): void {
  if (collab.suggestTask && !opts?.omitSuggestTask) {
    const descriptor = collabDescriptor('session_suggest_task')
    server.registerTool('session_suggest_task', { description: descriptor.description, inputSchema: jsonSchemaToZodShape(descriptor.inputSchema) }, async args => {
      try { return toolResultJson(await collab.suggestTask!(superoneSessionId, args)) }
      catch (error) { return collabErrorResult(error) }
    })
  }
  const listDesc = collabDescriptor('session_collab_list_agents')
  server.registerTool(
    'session_collab_list_agents',
    {
      description: listDesc.description,
      inputSchema: jsonSchemaToZodShape(listDesc.inputSchema),
    },
    async (args) => {
      try {
        const { id, environment } = (args ?? {}) as { id?: string; environment?: string }
        if (environment?.trim()) {
          if (collab.listRemoteAgents) return (await collab.listRemoteAgents(superoneSessionId, args ?? {})).reply
          return collabErrorResult(Object.assign(
            new Error('Agents on other machines are only listed from the SuperOne desktop app.'),
            { code: 'failed_precondition' },
          ))
        }
        const agents = (await collab.listAgents(superoneSessionId)) as SessionAgentProfile[]
        const wanted = id?.trim()
        if (!wanted) {
          // This node's agents always; the controller's machines when it answers.
          const environments = collab.listRemoteAgents
            ? await collab.listRemoteAgents(superoneSessionId, {}).then(forwardedEnvironments, () => undefined)
            : undefined
          return toolResultJson({ agents: agents.map(collabAgentSummary), ...(environments?.length ? { environments } : {}) })
        }
        const agent = agents.find((profile) => profile.id === wanted)
        return agent
          ? toolResultJson(collabAgentDetail(agent))
          : collabErrorResult(Object.assign(new Error(unknownCollabAgentMessage(wanted)), { code: 'not_found' }))
      } catch (err) {
        return collabErrorResult(err)
      }
    },
  )

  const reqDesc = collabDescriptor('session_collab_request')
  server.registerTool(
    'session_collab_request',
    {
      description: reqDesc.description,
      inputSchema: jsonSchemaToZodShape(reqDesc.inputSchema),
    },
    async (args, extra) => {
      try {
        const result = await collab.request(superoneSessionId, args ?? {}, extra?.signal)
        if (result instanceof ForwardedReply) return result.reply
        const status =
          result && typeof result === 'object' && 'status' in result
            ? String((result as { status: unknown }).status)
            : 'ok'
        // cancelled/rejected are structured outcomes for the agent (not transport errors).
        return toolResultJson(result, status === 'error')
      } catch (err) {
        return collabErrorResult(err)
      }
    },
  )

  const startDesc = collabDescriptor('session_collab_start')
  server.registerTool(
    'session_collab_start',
    {
      description: startDesc.description,
      inputSchema: jsonSchemaToZodShape(startDesc.inputSchema),
    },
    async (args) => {
      try {
        const result = await collab.start(superoneSessionId, args ?? {})
        return result instanceof ForwardedReply ? result.reply : toolResultJson(result)
      } catch (err) {
        return collabErrorResult(err)
      }
    },
  )

  const sendDesc = collabDescriptor('session_collab_send')
  server.registerTool(
    'session_collab_send',
    {
      description: sendDesc.description,
      inputSchema: jsonSchemaToZodShape(sendDesc.inputSchema),
    },
    async (args) => {
      try {
        const result = await collab.send(superoneSessionId, args ?? {})
        return result instanceof ForwardedReply ? result.reply : toolResultJson(result)
      } catch (err) {
        return collabErrorResult(err)
      }
    },
  )

  if (collab.detach) {
    const detachDesc = collabDescriptor('session_collab_detach')
    server.registerTool(
      'session_collab_detach',
      { description: detachDesc.description, inputSchema: jsonSchemaToZodShape(detachDesc.inputSchema) },
      async (args) => {
        try {
          const result = await collab.detach!(superoneSessionId, args ?? {})
          return result instanceof ForwardedReply ? result.reply : toolResultJson(result)
        }
        catch (err) { return collabErrorResult(err) }
      },
    )
  }

  const retrieveDesc = collabDescriptor('session_collab_retrieve')
  server.registerTool(
    'session_collab_retrieve',
    {
      description: retrieveDesc.description,
      inputSchema: jsonSchemaToZodShape(retrieveDesc.inputSchema),
    },
    async (args) => {
      try {
        const result = await collab.retrieve(superoneSessionId, args ?? {})
        return result instanceof ForwardedReply ? result.reply : toolResultJson(result)
      } catch (err) {
        return collabErrorResult(err)
      }
    },
  )
}
