import { resolve } from 'node:path'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { BOT_ACTION_DESCRIPTION, BOT_APPLY_DESCRIPTION, BOT_BEHAVIOR_DESCRIPTION, BOT_DELETE_DESCRIPTION, BOT_LIST_DESCRIPTION, BOT_REQUEST_SECRET_DESCRIPTION, BOT_TOOLS_RELOAD_DESCRIPTION, MESSAGE_REACT_DESCRIPTION, NOTIFY_USER_DESCRIPTION, ROOM_READ_DESCRIPTION, ROOM_SEND_DESCRIPTION, WORK_SESSION_ANSWER_DESCRIPTION } from '@superone/shared/superone-tool-descriptions'
import { BOT_ACTION_INPUT_SCHEMA, BOT_APPLY_INPUT_SCHEMA, BOT_BEHAVIOR_INPUT_SCHEMA, BOT_DELETE_INPUT_SCHEMA, BOT_LIST_INPUT_SCHEMA, BOT_REQUEST_SECRET_DESCRIPTION_MAX, BOT_REQUEST_SECRET_INPUT_SCHEMA, BOT_REQUEST_SECRET_LABEL_MAX, BOT_SECRET_NAME_PATTERN, BOT_TOOLS_RELOAD_CONTINUE_MAX, BOT_TOOLS_RELOAD_INPUT_SCHEMA, HOST_ACTION_BOT_HOME_DESCRIPTORS, MESSAGE_REACT_INPUT_SCHEMA, NOTIFY_USER_INPUT_SCHEMA, NOTIFY_USER_MESSAGE_MAX, ROOM_READ_INPUT_SCHEMA, ROOM_SEND_INPUT_SCHEMA, WORK_SESSION_ANSWER_INPUT_SCHEMA } from '@superone/shared/environment/host-action-bot-descriptors'
import { BOT_PIPELINE_EVENT_TYPES, type BotPipelineEventType } from '@superone/shared/bot-program'
import { BOT_HARNESS_IDS } from '@superone/shared/bot'
import { ROOM_MESSAGE_MAX, ROOM_READ_LIMIT_MAX } from '@superone/shared/bot-rooms'
import { WORK_REQUEST_ANSWER_MAX, WORK_REQUEST_ANSWERS_MAX, WORK_REQUEST_REASON_MAX } from '@superone/shared/bot-work-requests'
import { projectPathOfSession } from '../db/db-sessions'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'
import { getBotService } from '../bots/bot-service'
import { isBotHomeExplicitSession } from './bot-home-tools'
import { jsonSchemaToZodShape } from './json-schema-zod'

/** Bot management belongs to the main bot's Home Thread; no other session sees these tools. */
export function isMainBotHomeSession(sessionId: string): boolean {
  const service = getBotService()
  if (!service?.isEnabled()) return false
  const owner = service.sessionBot(sessionId)
  return owner?.bot.isMain === true && (owner.role === 'home' || owner.role === 'voice') && !owner.review
}

export function isBotOwnSession(sessionId: string): boolean {
  const service = getBotService()
  if (!service?.isEnabled()) return false
  const owner = service.sessionBot(sessionId)
  return !!owner && !owner.review && owner.role !== 'work' && owner.role !== 'consultation' && owner.role !== 'review'
}

function safeSessionProjectPath(sessionId: string): string | null {
  try {
    return projectPathOfSession(sessionId)
  } catch {
    return null
  }
}

export function isBotHomeWorkSession(sessionId: string, sessionProjectPath?: string | null): boolean {
  const service = getBotService()
  if (!service?.isEnabled()) return false
  const owner = service.sessionBot(sessionId)
  if (!owner || owner.review || owner.role !== 'work' || !owner.bot.homePath) return false
  const cwd = sessionProjectPath ?? safeSessionProjectPath(sessionId)
  if (!cwd) return false
  return resolve(cwd) === resolve(owner.bot.homePath)
}

export function canUseBotHomeTools(sessionId: string, sessionProjectPath?: string | null): boolean {
  return isBotOwnSession(sessionId) || isBotHomeWorkSession(sessionId, sessionProjectPath)
}

function registerBotHomeTools(server: McpServer, deps: BuiltInSuperoneToolDeps): void {
  server.registerTool(
    'bot_action',
    {
      description: BOT_ACTION_DESCRIPTION,
      inputSchema: {
        action: z.enum(['list', 'call']).describe(field(BOT_ACTION_INPUT_SCHEMA, 'action')),
        name: z.string().optional().describe(field(BOT_ACTION_INPUT_SCHEMA, 'name')),
        input: z.unknown().optional().describe(field(BOT_ACTION_INPUT_SCHEMA, 'input')),
      },
    },
    async (args, extra) => {
      const signal = extra?.signal && deps.signal ? AbortSignal.any([extra.signal, deps.signal]) : extra?.signal ?? deps.signal
      return (await import('./bot-action-tools')).botActionHandler(args, { ...deps, signal })
    },
  )
  server.registerTool(
    'bot_behavior',
    {
      description: BOT_BEHAVIOR_DESCRIPTION,
      inputSchema: {
        action: z.enum(['status', 'logs', 'configure', 'fork', 'use_upstream', 'test', 'dry_run', 'commit', 'deploy', 'rollback', 'set_mode']).describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'action')),
        scope: z.enum(['behaviors', 'actions', 'pipeline', 'all']).optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'scope')),
        target: z.string().optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'target')),
        eventType: z.enum(BOT_PIPELINE_EVENT_TYPES as [BotPipelineEventType, ...BotPipelineEventType[]]).optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'eventType')),
        event: z.unknown().optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'event')),
        state: z.record(z.string(), z.unknown()).optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'state')),
        kv: z.record(z.string(), z.unknown()).optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'kv')),
        status: z.enum(['completed', 'failed', 'stopped']).optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'status')),
        limit: z.number().int().min(1).max(50).optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'limit')),
        message: z.string().optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'message')),
        reason: z.string().optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'reason')),
        revision: z.string().optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'revision')),
        mode: z.enum(['default', 'custom']).optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'mode')),
        version: z.string().optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'version')),
        base: z.union([z.null(), z.object({ id: z.string().min(1), version: z.string().min(1) }).strict()]).optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'base')),
        dependencies: z.record(z.string(), z.unknown()).optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'dependencies')),
        edits: z.array(z.record(z.string(), z.unknown())).optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'edits')),
        replace: z.array(z.unknown()).optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'replace')),
        clearEventOverride: z.boolean().optional().describe(field(BOT_BEHAVIOR_INPUT_SCHEMA, 'clearEventOverride')),
      },
    },
    async (args) => (await import('./bot-behavior-tools')).botBehaviorHandler(args, deps),
  )
}

function registerBotHomeExplicitTools(server: McpServer, deps: BuiltInSuperoneToolDeps): void {
  if (!isBotHomeExplicitSession(deps.sessionId)) return
  for (const descriptor of HOST_ACTION_BOT_HOME_DESCRIPTORS) {
    server.registerTool(
      descriptor.name,
      {
        description: descriptor.description,
        inputSchema: jsonSchemaToZodShape(descriptor.inputSchema),
      },
      async (args, extra) => {
        const callDeps = { ...deps, signal: extra?.signal ?? deps.signal }
        const mod = await import('./bot-home-tools')
        switch (descriptor.name) {
          case 'bot_home_read':
            return mod.botHomeReadHandler(args as Record<string, unknown>, callDeps)
          case 'bot_home_post':
            return mod.botHomePostHandler(args as Record<string, unknown>, callDeps)
          case 'bot_session_list':
            return mod.botSessionListHandler(args as Record<string, unknown>, callDeps)
          case 'bot_session_read':
            return mod.botSessionReadHandler(args as Record<string, unknown>, callDeps)
          case 'bot_session_handoff':
            return mod.botSessionHandoffHandler(args as Record<string, unknown>, callDeps)
          default:
            return { content: [{ type: 'text' as const, text: `[Error] Unknown Bot Home tool: ${descriptor.name}` }], isError: true as const }
        }
      },
    )
  }
}

export function registerBotSessionTools(server: McpServer, deps: BuiltInSuperoneToolDeps): void {
  const sessionProjectPath = deps.sessionHost?.getSession?.(deps.sessionId)?.projectPath
  if (!isBotOwnSession(deps.sessionId)) {
    if (isBotHomeWorkSession(deps.sessionId, sessionProjectPath)) {
      registerBotHomeTools(server, deps)
    }
    return
  }
  server.registerTool(
    'notify_user',
    {
      description: NOTIFY_USER_DESCRIPTION,
      inputSchema: { message: z.string().min(1).max(NOTIFY_USER_MESSAGE_MAX).describe(field(NOTIFY_USER_INPUT_SCHEMA, 'message')) },
    },
    async (args) => (await import('./bot-notify-tools')).notifyUserHandler(args, deps),
  )
  server.registerTool(
    'room_send',
    {
      description: ROOM_SEND_DESCRIPTION,
      inputSchema: {
        roomId: z.string().optional().describe(field(ROOM_SEND_INPUT_SCHEMA, 'roomId')),
        message: z.string().min(1).max(ROOM_MESSAGE_MAX).optional().describe(field(ROOM_SEND_INPUT_SCHEMA, 'message')),
      },
    },
    async (args) => (await import('./bot-room-tools')).roomSendHandler(args, deps),
  )
  server.registerTool(
    'room_read',
    {
      description: ROOM_READ_DESCRIPTION,
      inputSchema: {
        roomId: z.string().optional().describe(field(ROOM_READ_INPUT_SCHEMA, 'roomId')),
        afterSeq: z.number().int().min(0).optional().describe(field(ROOM_READ_INPUT_SCHEMA, 'afterSeq')),
        beforeSeq: z.number().int().min(1).optional().describe(field(ROOM_READ_INPUT_SCHEMA, 'beforeSeq')),
        limit: z.number().int().min(1).max(ROOM_READ_LIMIT_MAX).optional().describe(field(ROOM_READ_INPUT_SCHEMA, 'limit')),
      },
    },
    async (args) => (await import('./bot-room-tools')).roomReadHandler(args, deps),
  )
  server.registerTool(
    'work_session_answer',
    {
      description: WORK_SESSION_ANSWER_DESCRIPTION,
      inputSchema: {
        sessionId: z.string().optional().describe(field(WORK_SESSION_ANSWER_INPUT_SCHEMA, 'sessionId')),
        requestId: z.string().optional().describe(field(WORK_SESSION_ANSWER_INPUT_SCHEMA, 'requestId')),
        decision: z.enum(['allow', 'deny']).optional().describe(field(WORK_SESSION_ANSWER_INPUT_SCHEMA, 'decision')),
        reason: z.string().max(WORK_REQUEST_REASON_MAX).optional().describe(field(WORK_SESSION_ANSWER_INPUT_SCHEMA, 'reason')),
        answers: z.array(z.string().min(1).max(WORK_REQUEST_ANSWER_MAX)).max(WORK_REQUEST_ANSWERS_MAX).optional().describe(field(WORK_SESSION_ANSWER_INPUT_SCHEMA, 'answers')),
      },
    },
    async (args) => (await import('./bot-work-tools')).workSessionAnswerHandler(args, deps),
  )
  server.registerTool(
    'message_react',
    {
      description: MESSAGE_REACT_DESCRIPTION,
      inputSchema: {
        emoji: z.string().min(1).max(16).describe(field(MESSAGE_REACT_INPUT_SCHEMA, 'emoji')),
        messageId: z.string().optional().describe(field(MESSAGE_REACT_INPUT_SCHEMA, 'messageId')),
        roomId: z.string().optional().describe(field(MESSAGE_REACT_INPUT_SCHEMA, 'roomId')),
      },
    },
    async (args) => (await import('./bot-react-tools')).messageReactHandler(args, deps),
  )
  server.registerTool(
    'bot_tools_reload',
    {
      description: BOT_TOOLS_RELOAD_DESCRIPTION,
      inputSchema: {
        scope: z.enum(['all', 'mcp', 'skill', 'miniapp']).optional().describe(field(BOT_TOOLS_RELOAD_INPUT_SCHEMA, 'scope')),
        continueWith: z.string().max(BOT_TOOLS_RELOAD_CONTINUE_MAX).optional().describe(field(BOT_TOOLS_RELOAD_INPUT_SCHEMA, 'continueWith')),
      },
    },
    async (args) => (await import('./bot-tool-reload-handler')).botToolsReloadHandler(args, deps),
  )
  server.registerTool(
    'bot_request_secret',
    {
      description: BOT_REQUEST_SECRET_DESCRIPTION,
      inputSchema: {
        name: z.string().regex(new RegExp(BOT_SECRET_NAME_PATTERN)).describe(field(BOT_REQUEST_SECRET_INPUT_SCHEMA, 'name')),
        label: z.string().min(1).max(BOT_REQUEST_SECRET_LABEL_MAX).describe(field(BOT_REQUEST_SECRET_INPUT_SCHEMA, 'label')),
        description: z.string().max(BOT_REQUEST_SECRET_DESCRIPTION_MAX).optional().describe(field(BOT_REQUEST_SECRET_INPUT_SCHEMA, 'description')),
        helpUrl: z.string().optional().describe(field(BOT_REQUEST_SECRET_INPUT_SCHEMA, 'helpUrl')),
        replace: z.boolean().optional().describe(field(BOT_REQUEST_SECRET_INPUT_SCHEMA, 'replace')),
      },
    },
    async (args, extra) => (await import('./bot-secret-tools')).botRequestSecretHandler(args, { ...deps, signal: extra?.signal ?? deps.signal }),
  )
  registerBotHomeTools(server, deps)
  registerBotHomeExplicitTools(server, deps)
}

function field(schema: { properties: Record<string, { description?: string }> }, name: string): string {
  return schema.properties[name]?.description ?? ''
}

export function registerBotTools(server: McpServer, deps: BuiltInSuperoneToolDeps): void {
  if (!isMainBotHomeSession(deps.sessionId)) return
  server.registerTool(
    'bot_list',
    {
      description: BOT_LIST_DESCRIPTION,
      inputSchema: { id: z.string().optional().describe(field(BOT_LIST_INPUT_SCHEMA, 'id')) },
    },
    async (args) => (await import('./bot-tools')).botListHandler(args, deps),
  )
  server.registerTool(
    'bot_apply',
    {
      description: BOT_APPLY_DESCRIPTION,
      inputSchema: {
        action: z.enum(['create', 'update']).describe(field(BOT_APPLY_INPUT_SCHEMA, 'action')),
        id: z.string().optional().describe(field(BOT_APPLY_INPUT_SCHEMA, 'id')),
        name: z.string().optional().describe(field(BOT_APPLY_INPUT_SCHEMA, 'name')),
        description: z.string().optional().describe(field(BOT_APPLY_INPUT_SCHEMA, 'description')),
        emoji: z.string().optional().describe(field(BOT_APPLY_INPUT_SCHEMA, 'emoji')),
        soul: z.string().optional().describe(field(BOT_APPLY_INPUT_SCHEMA, 'soul')),
        harnessId: z.enum(BOT_HARNESS_IDS).optional().describe(field(BOT_APPLY_INPUT_SCHEMA, 'harnessId')),
        model: z.string().optional().describe(field(BOT_APPLY_INPUT_SCHEMA, 'model')),
        effort: z.string().optional().describe(field(BOT_APPLY_INPUT_SCHEMA, 'effort')),
        permissionMode: z.string().optional().describe(field(BOT_APPLY_INPUT_SCHEMA, 'permissionMode')),
        environment: z.string().optional().describe(field(BOT_APPLY_INPUT_SCHEMA, 'environment')),
        projects: z.array(z.object({ remote: z.string(), path: z.string() }).strict()).max(20).optional()
          .describe(field(BOT_APPLY_INPUT_SCHEMA, 'projects')),
      },
    },
    async (args, extra) => (await import('./bot-tools')).botApplyHandler(args, { ...deps, signal: extra?.signal ?? deps.signal }),
  )
  server.registerTool(
    'bot_delete',
    {
      description: BOT_DELETE_DESCRIPTION,
      inputSchema: { ids: z.array(z.string()).min(1).max(20).describe(field(BOT_DELETE_INPUT_SCHEMA, 'ids')) },
    },
    async (args, extra) => (await import('./bot-tools')).botDeleteHandler(args, { ...deps, signal: extra?.signal ?? deps.signal }),
  )
}
