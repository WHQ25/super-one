import {
  executeMiniappCall,
  executeMiniappDevPack,
  executeMiniappDevPreview,
  executeMiniappDevRegister,
  executeMiniappDevReload,
  executeMiniappDevSetup,
  executeMiniappDevUpdateTypes,
  executeMiniappList,
  executeMiniappOpen,
  jsonToolReply,
  type MiniappToolCallContext,
  type MiniappToolConfirmDecision,
  type MiniappToolInterceptOutcome,
  type MiniappToolReply,
  type MiniAppRuntime,
} from '@superone/runtime/miniapp'
import type { HostActionToolReply } from '@superone/shared/environment'

export interface NodeMiniAppToolsDeps {
  runtime: MiniAppRuntime
  resolveProjectId: (sessionId: string) => string | null
  confirmToolCall: (input: {
    sessionId: string
    appId: string
    appName: string
    toolName: string
    description: string
    args: Record<string, unknown>
    signal?: AbortSignal
  }) => Promise<MiniappToolConfirmDecision>
  awaitToolIntercept: (input: {
    sessionId: string
    callId: string
    environmentId: string
    projectId: string | null
    appId: string
    toolName: string
    agentInput: Record<string, unknown>
    template: string
    templatePath: string
    timeoutMs?: number
    signal?: AbortSignal
  }) => Promise<MiniappToolInterceptOutcome>
  dispatchControllerAction?: (input: {
    sessionId: string
    toolName: 'miniapp_open' | 'miniapp_dev_preview' | 'miniapp_dev_reload'
    args: Record<string, unknown>
    signal?: AbortSignal
  }) => Promise<{ ok: boolean; note?: string }>
}

export interface NodeMiniAppTools {
  call(sessionId: string, toolName: string, args: unknown, signal?: AbortSignal): Promise<HostActionToolReply>
}

function asReply(reply: MiniappToolReply): HostActionToolReply {
  return reply as HostActionToolReply
}

export function createNodeMiniAppTools(deps: NodeMiniAppToolsDeps): NodeMiniAppTools {
  return {
    async call(sessionId, toolName, rawArgs, signal): Promise<HostActionToolReply> {
      const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
        ? rawArgs as Record<string, unknown>
        : {}
      const ctx: MiniappToolCallContext = {
        sessionId,
        projectId: deps.resolveProjectId(sessionId),
        signal,
      }
      switch (toolName) {
        case 'miniapp_list':
          return asReply(await executeMiniappList(ctx, {
            appId: typeof args.appId === 'string' ? args.appId : undefined,
            includeSchema: args.includeSchema === true,
          }, { runtime: deps.runtime }))
        case 'miniapp_call':
          return asReply(await executeMiniappCall(ctx, {
            appId: typeof args.appId === 'string' ? args.appId : '',
            tool: typeof args.tool === 'string' ? args.tool : '',
            input: args.input && typeof args.input === 'object' && !Array.isArray(args.input)
              ? args.input as Record<string, unknown>
              : undefined,
          }, {
            runtime: deps.runtime,
            confirmToolCall: deps.confirmToolCall,
            awaitToolIntercept: deps.awaitToolIntercept,
          }))
        case 'miniapp_open':
          return asReply(await executeMiniappOpen(ctx, {
            appId: typeof args.appId === 'string' ? args.appId : '',
          }, {
            runtime: deps.runtime,
            openControllerView: deps.dispatchControllerAction
              ? async (input) => {
                  const res = await deps.dispatchControllerAction!({
                    sessionId: input.sessionId,
                    toolName: 'miniapp_open',
                    args: {
                      environmentId: input.environmentId,
                      projectId: input.projectId,
                      appId: input.appId,
                      name: input.name,
                    },
                    signal: input.signal,
                  })
                  return { opened: res.ok, headless: !res.ok, note: res.note }
                }
              : undefined,
          }))
        case 'miniapp_dev_setup':
          return asReply(await executeMiniappDevSetup(ctx, {
            name: typeof args.name === 'string' ? args.name : '',
            slug: typeof args.slug === 'string' ? args.slug : '',
            directory: typeof args.directory === 'string' ? args.directory : '',
            scope: args.scope === 'user' ? 'user' : 'project',
            template: args.template === 'react' ? 'react' : 'vanilla',
            description: typeof args.description === 'string' ? args.description : undefined,
          }, { runtime: deps.runtime }))
        case 'miniapp_dev_register':
          return asReply(await executeMiniappDevRegister(ctx, {
            directory: typeof args.directory === 'string' ? args.directory : '',
            installScope: args.installScope === 'user' || args.installScope === 'project' ? args.installScope : 'none',
            force: args.force === true,
            name: typeof args.name === 'string' ? args.name : undefined,
          }, { runtime: deps.runtime }))
        case 'miniapp_dev_pack':
          return asReply(await executeMiniappDevPack({
            appDir: typeof args.appDir === 'string' ? args.appDir : '',
            outputDir: typeof args.outputDir === 'string' ? args.outputDir : '',
          }, { runtime: deps.runtime }))
        case 'miniapp_dev_update_types':
          return asReply(await executeMiniappDevUpdateTypes({
            appDir: typeof args.appDir === 'string' ? args.appDir : '',
          }, { runtime: deps.runtime }))
        case 'miniapp_dev_reload':
          return asReply(await executeMiniappDevReload(ctx, {
            appId: typeof args.appId === 'string' ? args.appId : '',
          }, {
            runtime: deps.runtime,
            reloadControllerView: deps.dispatchControllerAction
              ? async (input) => {
                  const res = await deps.dispatchControllerAction!({
                    sessionId: input.sessionId,
                    toolName: 'miniapp_dev_reload',
                    args: {
                      environmentId: input.environmentId,
                      projectId: input.projectId,
                      appId: input.appId,
                    },
                    signal: input.signal,
                  })
                  return { reloaded: res.ok, note: res.note }
                }
              : undefined,
          }))
        case 'miniapp_dev_preview':
          return asReply(await executeMiniappDevPreview(ctx, {
            appId: typeof args.appId === 'string' ? args.appId : '',
            tool: typeof args.tool === 'string' ? args.tool : '',
            phase: args.phase === 'intercept' || args.phase === 'standalone' ? args.phase : 'result',
            input: args.input && typeof args.input === 'object' && !Array.isArray(args.input)
              ? args.input as Record<string, unknown>
              : undefined,
            result: args.result,
            running: args.running === true,
            width: typeof args.width === 'number' ? args.width : undefined,
          }, {
            runtime: deps.runtime,
            previewControllerView: deps.dispatchControllerAction
              ? async (input) => {
                  const res = await deps.dispatchControllerAction!({
                    sessionId: input.sessionId,
                    toolName: 'miniapp_dev_preview',
                    args: {
                      environmentId: input.environmentId,
                      projectId: input.projectId,
                      appId: input.appId,
                      appName: input.appName,
                      tool: input.tool,
                      toolLabel: input.toolLabel,
                      phase: input.phase,
                      templatePath: input.templatePath,
                      input: input.input,
                      result: input.result,
                      running: input.running,
                      width: input.width,
                    },
                    signal: input.signal,
                  })
                  return { opened: res.ok, note: res.note }
                }
              : undefined,
          }))
        default:
          return asReply(jsonToolReply({ error: `Unknown miniapp tool: ${toolName}` }, true))
      }
    },
  }
}
