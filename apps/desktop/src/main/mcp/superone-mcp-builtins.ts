import { registerBotSessionTools, registerBotTools } from './bot-tool-registration'
import { isBotHomeExplicitSession } from './bot-home-tools'
import { memoryStoreForSession } from '../bots/bot-memory-store'
import { ENVIRONMENT_GET_INFO_DESCRIPTION, ARCHIVE_ENVIRONMENT_DESCRIPTION } from '@superone/shared/superone-tool-descriptions'
import { INTERACTION_MEMORY_TOOL_DEFS, memoryActor } from '@superone/shared/interaction-memory'
import { InteractionMemoryStore, executeInteractionMemoryTool } from '@superone/runtime/fs/interaction-memory'
import { jsonSchemaToZodShape } from './json-schema-zod'
import { ENVIRONMENT_GET_INFO_INPUT_SCHEMA } from '@superone/shared/environment/host-action-archive-descriptors'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { AppSettings, AppSettingsPatch } from '@superone/shared/agent-types'
import { existsSync } from 'fs'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import { z } from 'zod'
import { SESSION_TAG_INPUT_MAX } from '@superone/shared/session-tags'
import { getDesktopMiniAppRuntime, rememberMiniAppBasePath } from '../miniapp/desktop-miniapp-runtime'
import { resolveDesktopMiniAppSharedDtsDir } from '../node-host/desktop-miniapps'
import { generateSuperoneDts } from '@superone/runtime/miniapp'
import {
  miniappDevPreviewHandler,
  miniappDevReloadHandler,
  type MiniAppDevPreviewArgs,
  type MiniAppDevReloadArgs,
} from './miniapp-dev-debug-tools'

import {
  registerMediaTools,
  generateImageToolHandler,
  generateVideoToolHandler,
  listMediaProvidersHandler,
  videoStatusToolHandler,
  type GenerateImageArgs,
  type GenerateVideoArgs,
  type ListMediaProvidersArgs,
  type VideoStatusArgs,
} from './media-tools'
import {
  registerSpeechTools,
  generateSpeechToolHandler,
  listSpeechProvidersHandler,
  transcribeSpeechToolHandler,
  type GenerateSpeechArgs,
  type ListSpeechProvidersArgs,
  type TranscribeSpeechArgs,
} from './speech-tools'
import { manualReadHandler, registerManualTools } from './manual-tools'
import {
  BUILT_IN_SUPERONE_TOOL_DEFS,
  BUILT_IN_SUPERONE_TOOL_NAMES,
  TERMINAL_TOOL_NAMES,
  LAYOUT_TOOL_NAMES,
  CONFIG_SETTINGS_DOMAINS,
  CONFIG_READ_DESCRIPTION,
  CONFIG_APPLY_DESCRIPTION,
  SETUP_MINI_APP_DEV_DESCRIPTION,
  REGISTER_DEV_MINIAPP_DESCRIPTION,
  PACK_MINI_APP_DESCRIPTION,
  UPDATE_SUPERONE_TYPES_DESCRIPTION,
  MINIAPP_DEV_PREVIEW_DESCRIPTION,
  MINIAPP_DEV_PREVIEW_INPUT_SCHEMA,
  MINIAPP_DEV_RELOAD_DESCRIPTION,
  MINIAPP_DEV_RELOAD_INPUT_SCHEMA,
  RENAME_SESSION_DESCRIPTION,
  SESSION_TAG_DESCRIPTION,
  SESSION_TAG_LIST_DESCRIPTION,
  SESSION_TAGS_FILTER_DESCRIPTION,
  SESSION_TAG_MATCH_DESCRIPTION,
  PROJECT_LIST_DESCRIPTION,
  SESSION_LIST_DESCRIPTION,
  SESSION_SEARCH_DESCRIPTION,
  SESSION_READ_DESCRIPTION,
  SESSION_READ_MESSAGE_ID_DESCRIPTION,
  SESSION_READ_AROUND_DESCRIPTION,
  SESSION_READ_CURSOR_DESCRIPTION,
  SESSION_READ_LIMIT_DESCRIPTION,
  SESSION_READ_THINKING_DESCRIPTION,
  SESSION_CLEANUP_DESCRIPTION,
  SESSION_CLEANUP_ACTION_DESCRIPTION,
  AUTOMATION_LIST_DESCRIPTION,
  AUTOMATION_APPLY_DESCRIPTION,
  AUTOMATION_DELETE_DESCRIPTION,
  AUTOMATION_SCHEDULE_INPUT_SCHEMA,
  AUTOMATION_AGENT_CONFIG_INPUT_SCHEMA,
  LAUNCH_BRANCH_NAME_DESCRIPTION,
  LAUNCH_MODE_DESCRIPTION,
  LAUNCH_PERMISSION_MODE_DESCRIPTION,
  LAUNCH_SESSION_ID_DESCRIPTION,
  LAUNCH_ENVIRONMENT_DESCRIPTION,
  LAUNCH_SUMMARY_DESCRIPTION,
  LAUNCH_TITLE_DESCRIPTION,
  LAUNCH_TASK_DESCRIPTION,
  SESSION_LIST_AGENTS_DESCRIPTION,
  SESSION_REQUEST_AGENTS_DESCRIPTION,
  LAUNCH_CWD_DESCRIPTION,
  LAUNCH_WORKTREE_DESCRIPTION,
  SESSION_SEND_DESCRIPTION,
  SESSION_SEND_TO_DESCRIPTION,
  SESSION_SEND_CONTENT_DESCRIPTION,
  SESSION_SEND_URGENT_DESCRIPTION,
  SESSION_START_DESCRIPTION,
  START_LAUNCH_ID_DESCRIPTION,
  SESSION_RETRIEVE_DESCRIPTION,
  SESSION_RETRIEVE_FROM_DESCRIPTION,
  SESSION_DETACH_DESCRIPTION,
  SESSION_DETACH_SESSION_ID_DESCRIPTION,
  type BuiltInSuperoneToolName,
} from './superone-mcp-builtin-defs'
import { configApplyHandler, configReadHandler, type ConfigApplyArgs } from './config-tools'
import {
  SESSION_LIST_ORDER_ENUM,
  projectListHandler,
  sessionCleanupHandler,
  sessionListHandler,
  sessionReadHandler,
  sessionSearchHandler,
  type ProjectListArgs,
  type SessionCleanupArgs,
  type SessionListArgs,
  type SessionReadArgs,
  type SessionSearchArgs,
} from './session-archive-tools'
import {
  sessionRenameHandler,
  sessionTagHandler,
  sessionTagListHandler,
  type SessionTagArgs,
  type SessionTagListArgs,
} from './session-tag-tools'
import {
  automationApplyHandler,
  automationDeleteHandler,
  automationListHandler,
  type AutomationApplyArgs,
  type AutomationDeleteArgs,
  type AutomationListArgs,
} from './automation-tools'
import {
  registerWebhookTools,
  webhookApplyHandler,
  webhookDeleteHandler,
  webhookListHandler,
  type WebhookApplyArgs,
  type WebhookDeleteArgs,
  type WebhookListArgs,
} from './webhook-tools'
import type { SessionManager } from '../session/types'
import { sessionSuggestTaskHandler, type SessionSuggestTaskArgs } from './suggested-task-tools'
import {
  terminalActHandler,
  terminalSnapshotHandler,
  terminalTabsHandler,
  terminalWaitForHandler,
  type TerminalActArgs,
  type TerminalSnapshotArgs,
  type TerminalTabsArgs,
  type TerminalToolDeps,
  type TerminalWaitForArgs,
} from './terminal-tools'
import { layoutActHandler, layoutSnapshotHandler, type LayoutActArgs, type LayoutSnapshotArgs } from './layout-control-tools'
import type {
  ListCollaborationAgentsArgs,
  RequestSessionAgentsArgs,
  SessionSendArgs,
  SessionRetrieveArgs,
  SessionDetachArgs,
  SessionStartArgs,
} from '../session/session-collaboration'
import { SESSION_LIST_AGENTS_INPUT_SCHEMA } from '@superone/shared/environment/host-action-collaboration-descriptors'

export {
  BUILT_IN_SUPERONE_TOOL_DEFS,
  BUILT_IN_SUPERONE_TOOL_NAMES,
  type BuiltInSuperoneToolName,
}

export interface SessionTitleSetter {
  setTitle(title: string, source: 'user' | 'agent'): void
  /** Project directory this session is scoped to (present on the real Session object). */
  readonly projectPath?: string
  /** Directory the agent works in — a worktree when it has one (present on the real Session object). */
  readonly cwd?: string
  /** The harness running this session (present on the real Session object). */
  readonly harnessId?: import('@superone/shared/harness/harness-id').HarnessId
  readonly snapshot?: Pick<
    import('@superone/shared/session-types').SessionSnapshot,
    'harnessId' | 'acpAgentId' | 'apiProviderId' | 'selectedModel' | 'selectedEffort'
  >
  getUiSettings?(): import('@superone/shared/agent-types').SessionSettingsPatch
  getSelectedModel?(): string | undefined
  getSelectedEffort?(): import('@superone/shared/agent-types').SendMessageRequest['effort']
  getApiProviderId?(resolveDefault?: boolean): string | null
  /** Host-emitted AgentEvents (e.g. browser download task lifecycle). */
  emitHostEvent?(event: import('@superone/shared/agent-types').AgentEvent): void
  /**
   * Wake the agent with a non-human task notification. Claude uses SDK
   * origin `{ kind: 'task-notification' }`; other harnesses fall back to a
   * synthetic send.
   */
  injectTaskNotification?(content: string): Promise<void>
}

export interface SessionTitleHost {
  disposeSession?(sessionId: string): Promise<void>
  stopBackgroundTasks?(sessionId: string): Promise<void>
  /** Stop a settled session's turn and drop its harness process. The row stays. */
  releaseSettledSession?(sessionId: string): Promise<void>
  getSession(sessionId: string): SessionTitleSetter | null
  /** A desktop view (pane, mosaic tile or mini window) is drawing this session. */
  isSessionForeground?(sessionId: string): boolean
}

function collaborationHost(deps: BuiltInSuperoneToolDeps): SessionManager {
  const host = deps.sessionHost as SessionManager | null
  if (!host?.createSession || !host?.disposeSession) throw new Error('Session collaboration host is unavailable')
  return host
}

function sessionMemoryActor(deps: BuiltInSuperoneToolDeps): string {
  const session = deps.sessionHost?.getSession(deps.sessionId) as { harnessId?: string; getUiSettings?: () => { selectedModel?: string | null } } | null
  return memoryActor(session?.harnessId, session?.getUiSettings?.().selectedModel)
}

function sessionMemoryStore(deps: BuiltInSuperoneToolDeps): InteractionMemoryStore {
  const session = deps.sessionHost?.getSession(deps.sessionId)
  return memoryStoreForSession({ sessionId: deps.sessionId, projectPath: session?.projectPath, cwd: session?.cwd, actor: sessionMemoryActor(deps) })
}

export interface BuiltInSuperoneToolDeps {
  environmentGetInfo?: (args: import('./environment-archive-tools').EnvironmentGetInfoArgs) => Promise<import('@superone/shared/session-archive').ArchiveToolResult>
  archiveRead?: (tool: import('@superone/shared/session-archive').SessionArchiveTool, args: Record<string, unknown>, local: () => import('@superone/shared/session-archive').ArchiveToolResult) => Promise<import('@superone/shared/session-archive').ArchiveToolResult>
  notifyDevAppReady: (projectDir: string, appId: string) => void
  sessionId: string
  sessionHost: SessionTitleHost | null
  /** Persist an app-settings patch through the shared side-effect + broadcast path. */
  applyAppSettings: (patch: AppSettingsPatch) => Promise<AppSettings> | AppSettings
  configServices?: import('./config-resource-services').ConfigResourceServices
  /** Local terminal tabs + per-project command rules; absent where no PTY host exists. */
  terminals?: TerminalToolDeps
  signal?: AbortSignal
}

interface SetupMiniAppDevArgs {
  name: string
  slug: string
  directory: string
  scope?: 'project' | 'user'
  projectDir?: string
  template?: 'vanilla' | 'react'
  description?: string
}

interface RegisterDevMiniAppArgs {
  directory: string
  installScope?: 'user' | 'project' | 'none'
  projectDir?: string
  force?: boolean
  name?: string
}

async function setupMiniAppDev(args: SetupMiniAppDevArgs, deps: BuiltInSuperoneToolDeps) {
  try {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) throw new Error('MiniAppRuntime is unavailable.')
    const result = await runtime.service.setupDevMiniApp({
      name: args.name,
      appId: args.slug,
      targetDir: args.directory,
      projectDir: args.scope === 'user' ? null : (args.projectDir ?? null),
      template: args.template,
      description: args.description,
    })
    rememberMiniAppBasePath(result.entry.id, result.entry.distDir ?? result.entry.installDir)
    if (args.projectDir) deps.notifyDevAppReady(args.projectDir, result.entry.id)
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          status: 'created',
          appId: result.entry.id,
          name: args.name,
          appPath: result.sourceDir,
          installDir: result.entry.installDir,
          template: args.template ?? 'vanilla',
          scope: args.scope ?? 'project',
          buildRequired: (args.template ?? 'vanilla') === 'react',
        }),
      }],
    }
  } catch (err) {
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: err instanceof Error ? err.message : String(err) }) }],
    }
  }
}

async function registerDevMiniAppImpl(args: RegisterDevMiniAppArgs, deps: BuiltInSuperoneToolDeps) {
  try {
    const runtime = getDesktopMiniAppRuntime()
    if (!runtime) throw new Error('MiniAppRuntime is unavailable.')
    const entry = await runtime.service.registerDevMiniApp(args.directory, args.name)
    let installation: { scope: 'user' | 'project'; installDir: string } | undefined
    if (args.installScope && args.installScope !== 'none') {
      const scope = args.installScope
      if (scope === 'project' && !args.projectDir) {
        throw new Error('installScope="project" requires projectDir')
      }
      const installDir = await runtime.service.installDevPointer({
        appId: entry.appId,
        scope,
        projectDir: args.projectDir,
        force: args.force,
      })
      installation = { scope, installDir }
      if (scope === 'project' && args.projectDir) {
        deps.notifyDevAppReady(args.projectDir, entry.appId)
      }
    }
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          status: 'registered',
          appId: entry.appId,
          name: entry.name,
          sourceDir: entry.sourceDir,
          distDir: entry.distDir,
          installation,
        }),
      }],
    }
  } catch (err) {
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: err instanceof Error ? err.message : String(err) }) }],
    }
  }
}

async function packMiniApp(args: { appDir: string; outputDir: string }) {
  const runtime = getDesktopMiniAppRuntime()
  if (!runtime) throw new Error('MiniAppRuntime is unavailable.')
  const result = await runtime.packager.packApp(args.appDir, args.outputDir)
  return {
    content: [{ type: 'text' as const, text: JSON.stringify({ status: 'packed', outputPath: result.outputPath, appId: result.manifest.appId, version: result.manifest.version, fileCount: result.fileCount }) }],
  }
}

async function updateSuperoneTypes(args: { appDir: string }) {
  const srcPath = join(args.appDir, 'src', 'superone.d.ts')
  const rootPath = join(args.appDir, 'superone.d.ts')
  const targetPath = existsSync(srcPath) ? srcPath : existsSync(rootPath) ? rootPath : null

  if (!targetPath) {
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({ status: 'error', message: 'No existing superone.d.ts found. This tool is for updating existing type definitions. For new mini-apps, use miniapp_dev_setup with template "react".' }) }],
    }
  }

  await writeFile(targetPath, generateSuperoneDts(resolveDesktopMiniAppSharedDtsDir()), 'utf-8')
  return {
    content: [{ type: 'text' as const, text: JSON.stringify({ status: 'updated', path: targetPath }) }],
  }
}

export async function executeBuiltInSuperoneTool(
  toolName: BuiltInSuperoneToolName,
  args: Record<string, unknown>,
  deps: BuiltInSuperoneToolDeps,
) {
  switch (toolName) {
    case 'browser_memory_read':
    case 'browser_memory_write':
    case 'computer_memory_read':
    case 'computer_memory_write':
    case 'device_memory_read':
    case 'device_memory_write':
      return executeInteractionMemoryTool(toolName, args, sessionMemoryStore(deps), deps.signal)
    case 'read_manual':
      return manualReadHandler(args as { domain?: string; topic?: string; modules?: string[] })
    case 'miniapp_dev_setup':
      return setupMiniAppDev(args as unknown as SetupMiniAppDevArgs, deps)
    case 'miniapp_dev_register':
      return registerDevMiniAppImpl(args as unknown as RegisterDevMiniAppArgs, deps)
    case 'miniapp_dev_pack':
      return packMiniApp(args as { appDir: string; outputDir: string })
    case 'miniapp_dev_update_types':
      return updateSuperoneTypes(args as { appDir: string })
    case 'miniapp_dev_preview':
      return miniappDevPreviewHandler(args as unknown as MiniAppDevPreviewArgs, deps)
    case 'miniapp_dev_reload':
      return miniappDevReloadHandler(args as unknown as MiniAppDevReloadArgs, deps)
    case 'session_rename':
      return sessionRenameHandler(args as { title: string; tags?: string[] }, deps)
    case 'session_tag':
      return sessionTagHandler(args as unknown as SessionTagArgs, deps)
    case 'session_tag_list':
      return deps.archiveRead
        ? deps.archiveRead('session_tag_list', args, () => sessionTagListHandler(args as unknown as SessionTagListArgs, deps))
        : sessionTagListHandler(args as unknown as SessionTagListArgs, deps)
    case 'environment_get_info':
      return deps.environmentGetInfo?.(args as import('./environment-archive-tools').EnvironmentGetInfoArgs) ?? { content: [{ type: 'text' as const, text: '[Error] Environment discovery unavailable' }], isError: true }
    case 'project_list':
      return deps.archiveRead ? deps.archiveRead('project_list', args, () => projectListHandler(args as unknown as ProjectListArgs, deps)) : projectListHandler(args as unknown as ProjectListArgs, deps)
    case 'session_list':
      return deps.archiveRead ? deps.archiveRead('session_list', args, () => sessionListHandler(args as unknown as SessionListArgs, deps)) : sessionListHandler(args as unknown as SessionListArgs, deps)
    case 'session_search':
      return deps.archiveRead ? deps.archiveRead('session_search', args, () => sessionSearchHandler(args as unknown as SessionSearchArgs, deps)) : sessionSearchHandler(args as unknown as SessionSearchArgs, deps)
    case 'session_read':
      return deps.archiveRead ? deps.archiveRead('session_read', args, () => sessionReadHandler(args as unknown as SessionReadArgs, deps)) : sessionReadHandler(args as unknown as SessionReadArgs, deps)
    case 'session_cleanup':
      return sessionCleanupHandler(args as unknown as SessionCleanupArgs, deps)
    case 'automation_list':
      return automationListHandler(args as unknown as AutomationListArgs, deps)
    case 'automation_apply':
      return automationApplyHandler(args as unknown as AutomationApplyArgs, deps)
    case 'automation_delete':
      return automationDeleteHandler(args as unknown as AutomationDeleteArgs, deps)
    case 'webhook_list':
      return webhookListHandler(args as unknown as WebhookListArgs)
    case 'webhook_apply':
      return webhookApplyHandler(args as unknown as WebhookApplyArgs, deps)
    case 'webhook_delete':
      return webhookDeleteHandler(args as unknown as WebhookDeleteArgs, deps)
    case 'bot_list':
      return import('./bot-tools').then(({ botListHandler }) => botListHandler(args as { id?: string }, deps))
    case 'bot_apply':
      return import('./bot-tools').then(({ botApplyHandler }) => botApplyHandler(args as unknown as import('./bot-tools').BotApplyArgs, deps))
    case 'room_send':
      return import('./bot-room-tools').then(({ roomSendHandler }) => roomSendHandler(args as { roomId?: string; message?: string }, deps))
    case 'room_read':
      return import('./bot-room-tools').then(({ roomReadHandler }) => roomReadHandler(args as import('./bot-room-tools').RoomReadArgs, deps))
    case 'work_session_answer':
      return import('./bot-work-tools').then(({ workSessionAnswerHandler }) => workSessionAnswerHandler(args as import('./bot-work-tools').WorkSessionAnswerArgs, deps))
    case 'message_react':
      return import('./bot-react-tools').then(({ messageReactHandler }) => messageReactHandler(args as { emoji?: string; messageId?: string; roomId?: string }, deps))
    case 'notify_user':
      return import('./bot-notify-tools').then(({ notifyUserHandler }) => notifyUserHandler(args as { message: string }, deps))
    case 'bot_tools_reload':
      return import('./bot-tool-reload-handler').then(({ botToolsReloadHandler }) =>
        botToolsReloadHandler(args as import('./bot-tool-reload-handler').BotToolsReloadArgs, deps))
    case 'bot_request_secret':
      return import('./bot-secret-tools').then(({ botRequestSecretHandler }) =>
        botRequestSecretHandler(args as unknown as import('./bot-secret-tools').BotRequestSecretArgs, deps))
    case 'bot_action':
      return import('./bot-action-tools').then(({ botActionHandler }) =>
        botActionHandler(args, deps))
    case 'bot_behavior':
      return import('./bot-behavior-tools').then(({ botBehaviorHandler }) =>
        botBehaviorHandler(args, deps))
    case 'bot_home_read':
      return import('./bot-home-tools').then(({ botHomeReadHandler }) =>
        botHomeReadHandler(args, deps))
    case 'bot_home_post':
      return import('./bot-home-tools').then(({ botHomePostHandler }) =>
        botHomePostHandler(args, deps))
    case 'bot_session_list':
      return import('./bot-home-tools').then(({ botSessionListHandler }) =>
        botSessionListHandler(args, deps))
    case 'bot_session_read':
      return import('./bot-home-tools').then(({ botSessionReadHandler }) =>
        botSessionReadHandler(args, deps))
    case 'bot_session_handoff':
      return import('./bot-home-tools').then(({ botSessionHandoffHandler }) =>
        botSessionHandoffHandler(args, deps))
    case 'bot_delete':
      return import('./bot-tools').then(({ botDeleteHandler }) => botDeleteHandler(args as { ids: string[] }, deps))
    case 'session_collab_list_agents':
      return listAgentsResult(args as ListCollaborationAgentsArgs)
    case 'session_collab_request':
      return import('../session/session-collaboration').then(({ requestSessionAgents }) =>
        requestSessionAgents(deps.sessionId, args as unknown as RequestSessionAgentsArgs, collaborationHost(deps), deps.signal))
    case 'session_collab_start':
      return import('../session/session-collaboration').then(({ startSessionAgent }) =>
        startSessionAgent(deps.sessionId, args as unknown as SessionStartArgs, collaborationHost(deps)))
    case 'session_collab_send':
      return import('../session/session-collaboration').then(({ sendSessionMessage }) =>
        sendSessionMessage(deps.sessionId, args as unknown as SessionSendArgs, collaborationHost(deps), deps.signal))
    case 'session_collab_retrieve':
      return import('../session/session-collaboration').then(({ retrieveSessionMessages }) =>
        retrieveSessionMessages(deps.sessionId, args as unknown as SessionRetrieveArgs, collaborationHost(deps), deps.signal))
    case 'session_collab_detach':
      return import('../session/session-collaboration').then(({ detachSessionChild }) =>
        detachSessionChild(deps.sessionId, args as unknown as SessionDetachArgs, collaborationHost(deps)))
    case 'session_suggest_task':
      return sessionSuggestTaskHandler(args as unknown as SessionSuggestTaskArgs, deps)
    case 'config_read':
      return configReadHandler(args as { domain?: string; recordId?: string }, deps)
    case 'config_apply':
      return configApplyHandler(args as ConfigApplyArgs, deps)
    case 'media_list_providers':
      return listMediaProvidersHandler(args as ListMediaProvidersArgs)
    case 'media_generate_image':
      return generateImageToolHandler(args as unknown as GenerateImageArgs, deps)
    case 'media_generate_video':
      return generateVideoToolHandler(args as unknown as GenerateVideoArgs, deps)
    case 'media_video_status':
      return videoStatusToolHandler(args as unknown as VideoStatusArgs)
    case 'speech_list_providers':
      return listSpeechProvidersHandler(args as ListSpeechProvidersArgs)
    case 'speech_generate':
      return generateSpeechToolHandler(args as unknown as GenerateSpeechArgs, deps)
    case 'speech_transcribe':
      return transcribeSpeechToolHandler(args as unknown as TranscribeSpeechArgs, deps)
    case 'terminal_tabs':
      return terminalTabsHandler(args as unknown as TerminalTabsArgs, deps)
    case 'terminal_snapshot':
      return terminalSnapshotHandler(args as unknown as TerminalSnapshotArgs, deps)
    case 'terminal_act':
      return terminalActHandler(args as unknown as TerminalActArgs, deps)
    case 'terminal_wait_for':
      return terminalWaitForHandler(args as unknown as TerminalWaitForArgs, deps)
    case 'layout_snapshot':
      return layoutSnapshotHandler(args as unknown as LayoutSnapshotArgs, deps)
    case 'layout_act':
      return layoutActHandler(args as unknown as LayoutActArgs, deps)
  }
}

async function listAgentsResult(args: ListCollaborationAgentsArgs) {
  const { listCollaborationAgents } = await import('../session/session-collaboration')
  const result = await listCollaborationAgents(args)
  return result.ok
    ? { content: [{ type: 'text' as const, text: JSON.stringify(result.value) }] }
    : { content: [{ type: 'text' as const, text: `[Error] ${result.error}` }], isError: true as const }
}

export function registerSuperoneTools(server: McpServer, deps: BuiltInSuperoneToolDeps): void {
  server.registerTool(
    'session_collab_list_agents',
    { description: SESSION_LIST_AGENTS_DESCRIPTION, inputSchema: jsonSchemaToZodShape(SESSION_LIST_AGENTS_INPUT_SCHEMA) },
    (args) => listAgentsResult(args),
  )
  server.registerTool(
    'session_collab_request',
    {
      description: SESSION_REQUEST_AGENTS_DESCRIPTION,
      inputSchema: {
        launches: z.array(z.object({
          launchId: z.string().optional(),
          mode: z.enum(['spawn', 'handoff', 'link']).optional().describe(LAUNCH_MODE_DESCRIPTION),
          sessionId: z.string().min(1).optional().describe(LAUNCH_SESSION_ID_DESCRIPTION),
          environment: z.string().min(1).optional().describe(LAUNCH_ENVIRONMENT_DESCRIPTION),
          agentId: z.string().optional(),
          summary: z.string().trim().min(1).describe(LAUNCH_SUMMARY_DESCRIPTION),
          title: z.string().trim().min(1).max(64).optional().describe(LAUNCH_TITLE_DESCRIPTION),
          config: z.object({
            model: z.string().optional(),
            effort: z.string().optional(),
            fastMode: z.boolean().optional()
              .describe('Codex only. Enable the selected model\'s Fast service tier for this agent session.'),
            apiProviderId: z.string().optional(),
            permissionMode: z.enum(['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto', 'agent'])
              .optional()
              .describe(LAUNCH_PERMISSION_MODE_DESCRIPTION),
            sandboxMode: z.enum(['off', 'on', 'auto']).optional(),
            cwd: z.string().optional().describe(LAUNCH_CWD_DESCRIPTION),
            worktree: z.object({
              enabled: z.boolean(),
              baseBranch: z.string(),
              mode: z.enum(['branch', 'attach', 'detach']),
              branchName: z.string().optional().describe(LAUNCH_BRANCH_NAME_DESCRIPTION),
              carryLocalChanges: z.boolean().optional(),
            }).optional().describe(LAUNCH_WORKTREE_DESCRIPTION),
            harnessConfig: z.record(z.string(), z.unknown()).optional(),
          }).optional(),
        })).min(1).max(16),
      },
    },
    async (args, extra) => {
      const { requestSessionAgents } = await import('../session/session-collaboration')
      return requestSessionAgents(deps.sessionId, args, collaborationHost(deps), extra.signal)
    },
  )
  server.registerTool(
    'session_collab_start',
    {
      description: SESSION_START_DESCRIPTION,
      inputSchema: {
        launchId: z.string().min(1).describe(START_LAUNCH_ID_DESCRIPTION),
        task: z.string().max(100_000).optional().describe(LAUNCH_TASK_DESCRIPTION),
      },
    },
    async (args) => {
      const { startSessionAgent } = await import('../session/session-collaboration')
      return startSessionAgent(deps.sessionId, args, collaborationHost(deps))
    },
  )
  server.registerTool(
    'session_collab_send',
    {
      description: SESSION_SEND_DESCRIPTION,
      inputSchema: {
        to: z.string().min(1).optional().describe(SESSION_SEND_TO_DESCRIPTION),
        content: z.string().min(1).max(100_000).describe(SESSION_SEND_CONTENT_DESCRIPTION),
        clientMessageId: z.string().optional(),
        urgent: z.boolean().optional().describe(SESSION_SEND_URGENT_DESCRIPTION),
      },
    },
    async (args, extra) => {
      const { sendSessionMessage } = await import('../session/session-collaboration')
      return sendSessionMessage(deps.sessionId, args, collaborationHost(deps), extra.signal)
    },
  )
  server.registerTool(
    'session_collab_retrieve',
    {
      description: SESSION_RETRIEVE_DESCRIPTION,
      inputSchema: {
        from: z.array(z.string().min(1)).max(32).optional().describe(SESSION_RETRIEVE_FROM_DESCRIPTION),
      },
    },
    async (args, extra) => {
      const { retrieveSessionMessages } = await import('../session/session-collaboration')
      return retrieveSessionMessages(deps.sessionId, args, collaborationHost(deps), extra.signal)
    },
  )
  server.registerTool(
    'session_collab_detach',
    {
      description: SESSION_DETACH_DESCRIPTION,
      inputSchema: {
        sessionId: z.string().min(1).describe(SESSION_DETACH_SESSION_ID_DESCRIPTION),
      },
    },
    async (args) => {
      const { detachSessionChild } = await import('../session/session-collaboration')
      return detachSessionChild(deps.sessionId, args, collaborationHost(deps))
    },
  )

  for (const def of INTERACTION_MEMORY_TOOL_DEFS) {
    server.registerTool(def.name, { description: def.description, inputSchema: jsonSchemaToZodShape(def.inputSchema) },
      (args, extra) => executeInteractionMemoryTool(def.name, args, sessionMemoryStore(deps), extra.signal))
  }
  // These tools share the stdio-bridge JSON Schema so the two surfaces cannot drift.
  type SharedSchemaTool = (typeof TERMINAL_TOOL_NAMES)[number] | (typeof LAYOUT_TOOL_NAMES)[number] | 'session_suggest_task'
  const sharedSchemaHandlers: Record<SharedSchemaTool, (args: never, deps: BuiltInSuperoneToolDeps) => Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: true }>> = {
    terminal_tabs: terminalTabsHandler,
    terminal_snapshot: terminalSnapshotHandler,
    terminal_act: terminalActHandler,
    terminal_wait_for: terminalWaitForHandler,
    session_suggest_task: sessionSuggestTaskHandler,
    layout_snapshot: layoutSnapshotHandler,
    layout_act: layoutActHandler,
  }
  const botHomeExplicit = isBotHomeExplicitSession(deps.sessionId)
  for (const def of BUILT_IN_SUPERONE_TOOL_DEFS) {
    const handler = sharedSchemaHandlers[def.name as SharedSchemaTool]
    if (!handler) continue
    if (botHomeExplicit && def.name === 'session_suggest_task') continue
    server.registerTool(def.name, { description: def.description, inputSchema: jsonSchemaToZodShape(def.inputSchema) },
      (args, extra) => handler(args as never, { ...deps, signal: extra.signal ?? deps.signal }))
  }
  registerManualTools(server)

  server.tool(
    'miniapp_dev_setup',
    SETUP_MINI_APP_DEV_DESCRIPTION,
    {
      name: z.string().describe('Display name for the mini-app'),
      slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).describe('URL-safe lowercase identifier (e.g. "weather-app"). Used to build the appId. Must be lowercase alphanumeric with hyphens.'),
      directory: z.string().describe('Absolute path to the directory where the mini-app source will be scaffolded. For scope="project", this MUST be inside projectDir (e.g. <projectDir>/packages/my-app or <projectDir>/tools/dashboard). For scope="user", anywhere on disk (e.g. ~/code/my-tool).'),
      scope: z.enum(['project', 'user']).optional().describe('project (default): app visible only in the given project; .s1-dev.json is committable. user: app visible across every project on this machine.'),
      projectDir: z.string().optional().describe('Absolute path to the project directory. Required when scope="project".'),
      template: z.enum(['vanilla', 'react']).optional().describe('vanilla (default): single index.html, no build needed. react: React + TypeScript + Tailwind, requires `bun run build` after scaffold.'),
      description: z.string().optional().describe('Short description of what the app does'),
    },
    ({ name, slug, directory, scope, projectDir, template, description }) =>
      setupMiniAppDev({ name, slug, directory, scope, projectDir, template, description }, deps),
  )

  server.tool(
    'miniapp_dev_register',
    REGISTER_DEV_MINIAPP_DESCRIPTION,
    {
      directory: z.string().describe('Absolute path to the existing mini-app source directory. Must contain manifest.json at the root or under dist/.'),
      installScope: z.enum(['user', 'project', 'none']).optional().describe('Where to immediately install a dev pointer after registering. "none" (default) only registers.'),
      projectDir: z.string().optional().describe('Required when installScope="project".'),
      force: z.boolean().optional().describe('Overwrite an existing prod install at the chosen scope. Default false.'),
      name: z.string().optional().describe('Override the display name. Defaults to manifest.name.'),
    },
    (args) => registerDevMiniAppImpl(args as RegisterDevMiniAppArgs, deps),
  )

  server.tool(
    'miniapp_dev_pack',
    PACK_MINI_APP_DESCRIPTION,
    {
      appDir: z.string().describe('Absolute path to the mini-app directory containing manifest.json'),
      outputDir: z.string().describe('Absolute path to the directory where the .s1app file will be written'),
    },
    packMiniApp,
  )

  server.tool(
    'miniapp_dev_update_types',
    UPDATE_SUPERONE_TYPES_DESCRIPTION,
    {
      appDir: z.string().describe('Absolute path to the mini-app directory'),
    },
    updateSuperoneTypes,
  )

  server.registerTool(
    'miniapp_dev_preview',
    { description: MINIAPP_DEV_PREVIEW_DESCRIPTION, inputSchema: jsonSchemaToZodShape(MINIAPP_DEV_PREVIEW_INPUT_SCHEMA) },
    (args) => miniappDevPreviewHandler(args as unknown as MiniAppDevPreviewArgs, deps),
  )

  server.registerTool(
    'miniapp_dev_reload',
    { description: MINIAPP_DEV_RELOAD_DESCRIPTION, inputSchema: jsonSchemaToZodShape(MINIAPP_DEV_RELOAD_INPUT_SCHEMA) },
    (args) => miniappDevReloadHandler(args as unknown as MiniAppDevReloadArgs, deps),
  )

  server.registerTool(
    'config_read',
    {
      description: CONFIG_READ_DESCRIPTION,
      inputSchema: {
        domain: z.enum(CONFIG_SETTINGS_DOMAINS).optional().describe('Which settings domain to read. Omit to list all domains.'),
        recordId: z.string().optional().describe('Resource domains only: read one record\'s full current values instead of the record list.'),
      },
    },
    (args) => configReadHandler(args, deps),
  )

  server.registerTool(
    'config_apply',
    {
      description: CONFIG_APPLY_DESCRIPTION,
      inputSchema: {
        changes: z.array(z.object({
          key: z.string().describe('The settings field key, exactly as returned by config_read.'),
          value: z.union([z.string(), z.number(), z.boolean(), z.array(z.unknown()), z.record(z.string(), z.unknown())]).describe('The new value. Use "" to reset a clearable field to its default.'),
        })).optional().describe('Settings changes to propose. Mutually exclusive with `resource`.'),
        resource: z.object({
          resource: z.string().describe('The resource domain, e.g. "credential" — as returned by config_read.'),
          operation: z.enum(['create', 'update', 'delete']).describe('Which operation to perform.'),
          recordId: z.string().optional().describe('The record\'s `id` (from config_read). Required for update/delete.'),
          values: z.record(z.string(), z.unknown()).optional().describe('Field values keyed by field key. Required for create (all required fields) and update (only the fields being changed).'),
        }).optional().describe('A resource create/update/delete to propose. Mutually exclusive with `changes`.'),
      },
    },
    // Claude in-process MCP cancels tool calls via extra.signal — forward so
    // HostConfirmRegistry dismisses the settings dialog (stdio bridge sets deps.signal).
    (args, extra) => configApplyHandler(args, {
      ...deps,
      signal: extra?.signal ?? deps.signal,
    }),
  )

  server.registerTool(
    'session_rename',
    {
      description: RENAME_SESSION_DESCRIPTION,
      inputSchema: {
        title: z.string().min(1).max(80).describe('A concise 4-8 word title describing the current conversation topic.'),
        tags: z.array(z.string()).max(SESSION_TAG_INPUT_MAX).optional()
          .describe('Replace this session\'s tags (set). Pass 1–4 short kebab-case labels you choose, plus issue-N / pr-N when the session targets a tracker item. Reuse names from session_tag_list when they fit; invent when they don\'t. Empty array clears. Applied even when the title is user_locked.'),
      },
      _meta: { 'anthropic/alwaysLoad': true },
    },
    (args) => sessionRenameHandler(args, deps),
  )

  server.registerTool(
    'session_tag',
    {
      description: SESSION_TAG_DESCRIPTION,
      inputSchema: {
        sessionId: z.string().optional()
          .describe('One session to tag. Default: current. Mutually exclusive with sessionIds.'),
        sessionIds: z.array(z.string()).max(50).optional()
          .describe('Bulk target ids (max 50). add required; set/remove not allowed. Mutually exclusive with sessionId.'),
        add: z.array(z.string()).max(SESSION_TAG_INPUT_MAX).optional()
          .describe('Tags to add (normalized, de-duped). Mutually exclusive with remove/set.'),
        remove: z.array(z.string()).max(SESSION_TAG_INPUT_MAX).optional()
          .describe('Tags to remove. Mutually exclusive with add/set.'),
        set: z.array(z.string()).max(SESSION_TAG_INPUT_MAX).optional()
          .describe('Replace all tags. Empty array clears. Mutually exclusive with add/remove.'),
      },
      _meta: { 'anthropic/alwaysLoad': true },
    },
    (args) => sessionTagHandler(args, deps),
  )

  server.registerTool(
    'session_tag_list',
    {
      description: SESSION_TAG_LIST_DESCRIPTION,
      inputSchema: {
        environmentId: z.string().optional().describe(ARCHIVE_ENVIRONMENT_DESCRIPTION),
        query: z.string().optional().describe('Case-insensitive substring filter on tag name.'),
        kind: z.enum(['label', 'ref', 'all']).optional()
          .describe('label (default) = topic labels; ref = issue-N / pr-N references; all = both.'),
        includeHidden: z.boolean().optional().describe('Count hidden sessions. Default false.'),
        projectId: z
          .string()
          .optional()
          .describe('List tags in this SuperOne project id only (from project_list). Mutually exclusive with allProjects. Default: current project.'),
        allProjects: z
          .boolean()
          .optional()
          .describe('List tags across every SuperOne project. Mutually exclusive with projectId. Default false.'),
        limit: z.number().int().min(1).max(100).optional().describe('Max rows. Default 50, max 100.'),
        offset: z.number().int().min(0).optional().describe('Pagination offset. Default 0.'),
      },
    },
    async (args) => deps.archiveRead
      ? deps.archiveRead('session_tag_list', args, () => sessionTagListHandler(args, deps))
      : sessionTagListHandler(args, deps),
  )

  server.registerTool('environment_get_info', { description: ENVIRONMENT_GET_INFO_DESCRIPTION, inputSchema: jsonSchemaToZodShape(ENVIRONMENT_GET_INFO_INPUT_SCHEMA) }, async (args) => deps.environmentGetInfo?.(args) ?? { content: [{ type: 'text' as const, text: '[Error] Environment discovery unavailable' }], isError: true })

  server.registerTool(
    'project_list',
    {
      description: PROJECT_LIST_DESCRIPTION,
      inputSchema: {
        environmentId: z.string().optional().describe(ARCHIVE_ENVIRONMENT_DESCRIPTION),
        query: z.string().optional().describe('Case-insensitive substring filter on project name or path.'),
        limit: z.number().int().min(1).max(100).optional().describe('Max rows. Default 50, max 100.'),
        offset: z.number().int().min(0).optional().describe('Pagination offset. Default 0.'),
      },
    },
    async (args) => deps.archiveRead ? deps.archiveRead('project_list', args, () => projectListHandler(args, deps)) : projectListHandler(args, deps),
  )

  server.registerTool(
    'session_list',
    {
      description: SESSION_LIST_DESCRIPTION,
      inputSchema: {
        environmentId: z.string().optional().describe(ARCHIVE_ENVIRONMENT_DESCRIPTION),
        query: z.string().optional().describe('Case-insensitive title substring filter.'),
        harness: z.enum(['claude', 'codex', 'acp', 'acp-grok', 'acp-antigravity', 'opencode']).optional().describe('Filter by harness. `acp` matches both ACP harnesses.'),
        includeHidden: z.boolean().optional().describe('Include hidden sessions. Default false.'),
        includePinnedOnly: z.boolean().optional().describe('Only pinned sessions. Default false.'),
        parentOnly: z.boolean().optional().describe('Exclude collab child sessions. Default false.'),
        olderThan: z.string().optional().describe('ISO timestamp — only sessions last active before this.'),
        newerThan: z.string().optional().describe('ISO timestamp — only sessions last active after this.'),
        tags: z.array(z.string()).max(8).optional().describe(SESSION_TAGS_FILTER_DESCRIPTION),
        tagMatch: z.enum(['any', 'all']).optional().describe(SESSION_TAG_MATCH_DESCRIPTION),
        projectId: z
          .string()
          .optional()
          .describe('List sessions in this SuperOne project id only (from project_list). Mutually exclusive with allProjects. Default: current project.'),
        allProjects: z
          .boolean()
          .optional()
          .describe('List sessions across every SuperOne project. Mutually exclusive with projectId. Default false.'),
        order: z
          .enum(SESSION_LIST_ORDER_ENUM)
          .optional()
          .describe(
            'Sort order. Default last_active_desc. last_active_asc = oldest first. created_* by createdAt; message_count_* by message count; size_* ranks by approx stored transcript size and includes sizeBytes (character length of message JSON, not disk page-file bytes).',
          ),
        limit: z.number().int().min(1).max(50).optional().describe('Max rows. Default 20, max 50.'),
        offset: z.number().int().min(0).optional().describe('Pagination offset. Default 0.'),
      },
    },
    async (args) => deps.archiveRead ? deps.archiveRead('session_list', args, () => sessionListHandler(args, deps)) : sessionListHandler(args, deps),
  )

  server.registerTool(
    'session_search',
    {
      description: SESSION_SEARCH_DESCRIPTION,
      inputSchema: {
        environmentId: z.string().optional().describe(ARCHIVE_ENVIRONMENT_DESCRIPTION),
        query: z.string().min(1).describe('Search terms (AND). Matches title and message text.'),
        harness: z.enum(['claude', 'codex', 'acp', 'acp-grok', 'acp-antigravity', 'opencode']).optional(),
        sessionIds: z.array(z.string()).max(32).optional().describe('Optional: restrict search to these session ids.'),
        role: z.enum(['user', 'assistant', 'any']).optional().describe('Message role filter. Default any.'),
        olderThan: z.string().optional().describe('ISO timestamp — only messages created before this.'),
        newerThan: z.string().optional().describe('ISO timestamp — only messages created after this.'),
        tags: z.array(z.string()).max(8).optional().describe(SESSION_TAGS_FILTER_DESCRIPTION),
        tagMatch: z.enum(['any', 'all']).optional().describe(SESSION_TAG_MATCH_DESCRIPTION),
        projectId: z
          .string()
          .optional()
          .describe('Search this SuperOne project id only. Mutually exclusive with allProjects. Default: current project.'),
        allProjects: z
          .boolean()
          .optional()
          .describe('Search every SuperOne project. Mutually exclusive with projectId. Default false.'),
        limit: z.number().int().min(1).max(50).optional().describe('Max hits. Default 20, max 50.'),
      },
    },
    async (args) => deps.archiveRead ? deps.archiveRead('session_search', args, () => sessionSearchHandler(args, deps)) : sessionSearchHandler(args, deps),
  )

  server.registerTool(
    'session_read',
    {
      description: SESSION_READ_DESCRIPTION,
      inputSchema: {
        environmentId: z.string().optional().describe(ARCHIVE_ENVIRONMENT_DESCRIPTION),
        sessionId: z
          .string()
          .min(1)
          .describe('Target SuperOne session id from session_list or session_search (any project). Do not pass the current session.'),
        view: z.enum(['meta', 'user', 'assistant', 'text', 'tools', 'tool_detail']).optional()
          .describe('meta | user | assistant | text | tools | tool_detail. Default text.'),
        messageId: z.string().optional().describe(SESSION_READ_MESSAGE_ID_DESCRIPTION),
        around: z.number().int().min(0).max(50).optional()
          .describe(SESSION_READ_AROUND_DESCRIPTION),
        cursor: z.number().int().optional()
          .describe(SESSION_READ_CURSOR_DESCRIPTION),
        limit: z.number().int().min(1).max(50).optional().describe(SESSION_READ_LIMIT_DESCRIPTION),
        includeThinking: z.boolean().optional().describe(SESSION_READ_THINKING_DESCRIPTION),
        toolUseId: z.string().optional().describe('Required for view=tool_detail.'),
      },
    },
    async (args) => deps.archiveRead ? deps.archiveRead('session_read', args, () => sessionReadHandler(args, deps)) : sessionReadHandler(args, deps),
  )

  server.registerTool(
    'session_cleanup',
    {
      description: SESSION_CLEANUP_DESCRIPTION,
      inputSchema: {
        action: z.enum(['settle', 'unsettle', 'delete'])
          .describe(SESSION_CLEANUP_ACTION_DESCRIPTION),
        sessionIds: z.array(z.string()).min(1).max(50).describe('Session ids from session_list to act on.'),
        includePinned: z.boolean().optional().describe('Allow pinned sessions. Default false.'),
        maxDelete: z.number().int().min(1).max(50).optional().describe('Hard cap. Default 50.'),
      },
    },
    // Claude in-process MCP cancels tool calls via extra.signal — forward it so
    // HostConfirmRegistry dismisses the delete prompt (stdio bridge already sets deps.signal).
    (args, extra) => sessionCleanupHandler(args, {
      ...deps,
      signal: extra?.signal ?? deps.signal,
    }),
  )

  const scheduleSchema = z.object({
    type: z.enum(['one-time', 'recurring', 'manual']),
    cron: z.string().optional().describe('Cron expression for recurring (required when type=recurring unless crons is set).'),
    crons: z.array(z.string()).optional().describe('Multiple cron expressions for recurring schedules with different times per day.'),
    runAt: z.string().optional().describe('ISO timestamp for one-time (required when type=one-time unless runAts is set).'),
    runAts: z.array(z.string()).optional().describe('Multiple ISO timestamps for one-time schedules.'),
    preset: z.enum(['hourly', 'daily', 'weekly', 'monthly', 'custom']).optional(),
    timeOfDay: z.string().optional().describe('HH:mm local time hint for daily/weekly/monthly presets.'),
    timesOfDay: z.array(z.string()).optional().describe('Multiple HH:mm local time hints for daily preset.'),
    dayOfWeek: z.array(z.number().int().min(0).max(6)).optional().describe('0=Sun … 6=Sat for weekly preset.'),
    weeklySchedules: z.array(z.object({
      day: z.number().int().min(0).max(6),
      times: z.array(z.string()),
    })).optional().describe('Per-weekday times (day 0=Sun … 6=Sat, times HH:mm) for weekly preset.'),
    dayOfMonth: z.array(z.number().int().min(1).max(31)).optional().describe('1–31 for monthly preset.'),
    monthlySchedules: z.array(z.object({
      day: z.number().int().min(1).max(31),
      times: z.array(z.string()),
    })).optional().describe('Per-day times (day 1–31, times HH:mm) for monthly preset.'),
    minuteOfHour: z.number().int().min(0).max(59).optional().describe('Minute for hourly preset.'),
    minutesOfHour: z.array(z.number().int().min(0).max(59)).optional().describe('Multiple minutes (0–59) for hourly preset.'),
    summary: z
      .string()
      .min(1)
      .max(200)
      .describe(
        'Natural-language schedule for the UI in the user\'s language '
        + '(e.g. "Every weekday at 9:00 AM", "每天上午 9 点"). Required.',
      ),
  }).describe(AUTOMATION_SCHEDULE_INPUT_SCHEMA.description as string)

  const agentConfigSchema = z.object({
    type: z.enum(['claude', 'codex', 'acp', 'opencode']),
    agentName: z.string().optional().describe('Claude only: named agent profile.'),
    model: z.string().optional(),
    effort: z.string().optional().describe('Unified effort (Claude / Codex / ACP / OpenCode).'),
    permissionMode: z
      .enum(['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto', 'agent'])
      .optional()
      .describe('Unified permission mode. Prefer bypassPermissions for unattended runs.'),
    sandboxMode: z.enum(['off', 'on', 'auto']).optional().describe('Claude sandbox (ignored by other harnesses).'),
    apiProviderId: z.string().optional().describe('Optional third-party AI provider credential id.'),
    acpAgentId: z.string().optional().describe('ACP only: agent id (e.g. grok-build).'),
    reasoningEffort: z
      .enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
      .optional()
      .describe('Codex legacy alias for effort.'),
    permissionPreset: z
      .enum(['read-only', 'default', 'auto-review', 'full-access'])
      .optional()
      .describe('Codex legacy alias for permissionMode (full-access ≈ bypassPermissions).'),
    worktree: z.object({
      kind: z.enum(['local', 'existing', 'create']),
      path: z.string().optional().describe('Worktree path (required when kind="existing").'),
      branch: z.string().optional().describe('Optional branch label for kind="existing".'),
      baseBranch: z.string().optional().describe('Base ref/branch to create from (required when kind="create").'),
      mode: z.enum(['branch', 'attach', 'detach']).optional().describe('Worktree creation mode for kind="create" (default "branch").'),
      branchName: z.string().optional().describe('Optional branch name for kind="create" (auto-generated when omitted).'),
      carryLocalChanges: z.boolean().optional().describe('Carry uncommitted local changes into the new worktree for kind="create".'),
    }).optional().describe(
      'Where the automation runs: { kind: "local" } (default, project root), '
      + '{ kind: "existing", path, branch? }, or '
      + '{ kind: "create", baseBranch, mode?, branchName?, carryLocalChanges? } (creates a worktree on each run; mode defaults to "branch", use "detach" for detached HEAD).',
    ),
  }).describe(AUTOMATION_AGENT_CONFIG_INPUT_SCHEMA.description as string)

  server.registerTool(
    'automation_list',
    {
      description: AUTOMATION_LIST_DESCRIPTION,
      inputSchema: {
        id: z.string().optional().describe('When set, return full detail for this automation (must belong to the current project).'),
        enabled: z.boolean().optional().describe('Filter by enabled state. Omit for all.'),
        query: z.string().optional().describe('Case-insensitive name substring filter.'),
        limit: z.number().int().min(1).max(100).optional().describe('Max rows. Default 50, max 100.'),
        offset: z.number().int().min(0).optional().describe('Pagination offset. Default 0.'),
        botId: z.string().optional().describe("Bots only: list this bot's routines instead of the current project's automations, wherever the bot runs. Only the main bot may name another bot."),
      },
    },
    (args) => automationListHandler(args, deps),
  )

  server.registerTool(
    'automation_apply',
    {
      description: AUTOMATION_APPLY_DESCRIPTION,
      inputSchema: {
        action: z.enum(['create', 'update']).describe('create a new automation, or update an existing one (including toggle enabled).'),
        id: z.string().optional().describe('Required for update. Automation id from automation_list.'),
        name: z.string().optional().describe('Display name. Required for create; optional for update.'),
        prompt: z.string().optional().describe('Prompt sent to the agent when the automation runs. Required for create; optional for update.'),
        enabled: z.boolean().optional().describe('Whether the scheduler will run this automation. Create defaults to true; use false to pause.'),
        botId: z.string().optional().describe('Bots only: whose routine this is. Defaults to the calling bot; only the main bot may name another bot. Needed to update a routine of a bot on another computer.'),
        runTarget: z.enum(['isolated', 'home']).optional().describe('Bots only: isolated (default) runs in a fresh background session and leaves a result card in the Home Thread; home runs as a turn in the Home Thread (a heartbeat) and is skipped when the thread is busy. At most every 15 minutes.'),
        schedule: scheduleSchema.optional(),
        agentConfig: agentConfigSchema.optional(),
      },
    },
    async (args, extra) => (await automationApplyHandler(args as AutomationApplyArgs, {
      ...deps,
      signal: extra?.signal ?? deps.signal,
    })) ?? { content: [{ type: 'text' as const, text: 'Automation change cancelled.' }], isError: true },
  )

  server.registerTool(
    'automation_delete',
    {
      description: AUTOMATION_DELETE_DESCRIPTION,
      inputSchema: {
        ids: z.array(z.string()).min(1).max(20).describe('Automation ids from automation_list to delete (current project, or the bot named by botId).'),
        botId: z.string().optional().describe('Bots only: the ids are routines of this bot, wherever it runs. Only the main bot may name another bot.'),
      },
    },
    async (args, extra) => (await automationDeleteHandler(args, {
      ...deps,
      signal: extra?.signal ?? deps.signal,
    })) ?? { content: [{ type: 'text' as const, text: 'Automation deletion cancelled.' }], isError: true },
  )

  registerWebhookTools(server, deps)
  registerBotTools(server, deps)
  registerBotSessionTools(server, deps)

  registerMediaTools(server, deps)
  registerSpeechTools(server, deps)
}
