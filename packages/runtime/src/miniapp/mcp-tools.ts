import { randomUUID } from 'node:crypto'
import type { MiniAppEntry, MiniAppToolDefinition } from '@superone/shared/miniapp-types'
import { encodeMiniAppOrigin } from '@superone/shared/miniapp-url'
import { formatValidationIssues, validateToolInput } from './input-validate'
import type { MiniAppRuntime } from './runtime'

export interface MiniappToolReply {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError?: true
}

export interface MiniappToolConfirmDecision {
  action: 'accept' | 'decline' | 'cancel'
  alwaysAllow?: boolean
}

export interface MiniappToolInterceptOutcome {
  status: 'submitted' | 'cancelled'
  userInput?: Record<string, unknown>
  reason?: string
}

export interface MiniappToolCallContext {
  sessionId: string
  projectId: string | null
  signal?: AbortSignal
}

export interface MiniappOpenControllerResult {
  opened: boolean
  headless?: boolean
  note?: string
}

export interface MiniappToolExecutorDeps {
  runtime: MiniAppRuntime
  confirmToolCall: (input: {
    sessionId: string
    appId: string
    appName: string
    toolName: string
    description: string
    args: Record<string, unknown>
    signal?: AbortSignal
  }) => Promise<MiniappToolConfirmDecision>
  awaitToolIntercept?: (input: {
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
  openControllerView?: (input: {
    sessionId: string
    environmentId: string
    projectId: string | null
    appId: string
    name: string
    signal?: AbortSignal
  }) => Promise<MiniappOpenControllerResult>
}

export function jsonToolReply(value: unknown, isError = false, structuredContent?: Record<string, unknown>): MiniappToolReply {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    ...(structuredContent ? { structuredContent } : {}),
    ...(isError ? { isError: true } : {}),
  }
}

export async function executeMiniappList(
  ctx: MiniappToolCallContext,
  args: { appId?: string; includeSchema?: boolean },
  deps: Pick<MiniappToolExecutorDeps, 'runtime'>,
): Promise<MiniappToolReply> {
  try {
    const apps = await deps.runtime.list(ctx.projectId)
    const filtered = args.appId ? apps.filter((app) => app.id === args.appId) : apps
    const authorized = new Set(deps.runtime.authorization.listAuthorizedApps(ctx.sessionId).map((item) => item.appId))
    const rows = filtered.map((app) => ({
      appId: app.id,
      name: app.manifest.name,
      version: app.manifest.version,
      description: app.manifest.description,
      isDev: app.isDev,
      authorized: authorized.has(app.id),
      tools: (app.manifest.tools ?? []).map((tool) => ({
        name: tool.name,
        description: tool.description,
        ...(tool.displayName ? { displayName: tool.displayName } : {}),
        ...(tool.standalone ? { standalone: true } : {}),
        ...(args.includeSchema ? { inputSchema: tool.inputSchema } : {}),
      })),
    }))
    return jsonToolReply({ apps: rows })
  } catch (error) {
    return jsonToolReply({ error: error instanceof Error ? error.message : String(error) }, true)
  }
}

async function resolveAndAuthorizeApp(
  ctx: MiniappToolCallContext,
  appId: string,
  runtime: MiniAppRuntime,
): Promise<MiniAppEntry> {
  const authorized = await runtime.authorize({
    projectId: ctx.projectId,
    sessionId: ctx.sessionId,
    appIds: [appId],
  })
  if (!authorized.includes(appId)) {
    throw new Error(`Mini-app not found or failed to authorize: ${appId}`)
  }
  const record = runtime.authorization.getAuthorizedApp(ctx.sessionId, appId)
  if (!record) throw new Error(`Mini-app authorization missing: ${appId}`)
  return record.entry
}

function findToolDef(entry: MiniAppEntry, toolName: string): MiniAppToolDefinition | undefined {
  return entry.manifest.tools?.find((item) => item.name === toolName)
}

function buildPresentationMeta(
  environmentId: string,
  projectId: string | null,
  entry: MiniAppEntry,
  toolDef: MiniAppToolDefinition,
  callId: string,
): Record<string, unknown> | undefined {
  const resultTemplate = toolDef.renderer?.result?.template
  if (!resultTemplate) return undefined
  const templatePath = entry.manifest.templates?.[resultTemplate]
  if (!templatePath) return undefined
  return {
    miniapp: {
      environmentId,
      projectId,
      appId: entry.id,
      toolName: toolDef.name,
      callId,
      template: resultTemplate,
      templatePath,
      phase: toolDef.standalone ? 'standalone' : 'result',
      originScope: encodeMiniAppOrigin(environmentId, projectId, entry.id),
      ...(toolDef.renderer?.result?.autoExpand ? { autoExpand: true } : {}),
    },
  }
}

export async function executeMiniappCall(
  ctx: MiniappToolCallContext,
  args: { appId: string; tool: string; input?: Record<string, unknown> },
  deps: MiniappToolExecutorDeps,
): Promise<MiniappToolReply> {
  if (!args.appId || !args.tool) {
    return jsonToolReply({ error: 'appId and tool are required' }, true)
  }
  try {
    const entry = await resolveAndAuthorizeApp(ctx, args.appId, deps.runtime)
    const toolDef = findToolDef(entry, args.tool)
    if (!toolDef) {
      return jsonToolReply({ error: `Tool "${args.tool}" is not declared by mini-app "${args.appId}"` }, true)
    }

    const rawInput = args.input && typeof args.input === 'object' && !Array.isArray(args.input) ? args.input : {}
    const validation = validateToolInput(toolDef.inputSchema, rawInput)
    if (!validation.ok) {
      return jsonToolReply(
        {
          error: `Invalid input for ${args.appId}.${args.tool}: ${formatValidationIssues(validation.issues)}`,
          issues: validation.issues,
        },
        true,
      )
    }

    const preapproved = await deps.runtime.getPreapproved(entry.id)
    if (!preapproved.includes(toolDef.name)) {
      const decision = await deps.confirmToolCall({
        sessionId: ctx.sessionId,
        appId: entry.id,
        appName: entry.manifest.name,
        toolName: toolDef.name,
        description: toolDef.description,
        args: rawInput,
        signal: ctx.signal,
      })
      if (decision.action !== 'accept') {
        return jsonToolReply({ status: 'denied', appId: entry.id, tool: toolDef.name }, true)
      }
      if (decision.alwaysAllow) {
        await deps.runtime.setPreapproved(entry.id, [...preapproved, toolDef.name])
      }
    }

    const callId = randomUUID()
    let effectiveInput = rawInput
    const intercept = toolDef.renderer?.intercept
    if (intercept) {
      const templatePath = entry.manifest.templates?.[intercept.template]
      if (!templatePath) {
        return jsonToolReply({ error: `Intercept template "${intercept.template}" not found in manifest` }, true)
      }
      if (!deps.awaitToolIntercept) {
        return jsonToolReply({ error: `Tool "${args.appId}.${args.tool}" requires UI intercept which is unavailable` }, true)
      }
      const outcome = await deps.awaitToolIntercept({
        sessionId: ctx.sessionId,
        callId,
        environmentId: deps.runtime.environmentId,
        projectId: ctx.projectId,
        appId: entry.id,
        toolName: toolDef.name,
        agentInput: rawInput,
        template: intercept.template,
        templatePath,
        timeoutMs: intercept.timeoutMs,
        signal: ctx.signal,
      })
      if (outcome.status === 'cancelled') {
        if (intercept.onCancel === 'resolve-empty') {
          effectiveInput = {}
        } else {
          return jsonToolReply(
            { status: 'cancelled', reason: outcome.reason ?? 'User cancelled intercept', appId: entry.id, tool: toolDef.name },
            true,
          )
        }
      } else if (outcome.userInput) {
        effectiveInput = intercept.inputMerge === 'replace'
          ? { ...outcome.userInput }
          : { ...rawInput, ...outcome.userInput }
      }
    }

    const result = await deps.runtime.hostManager.executeTool(
      ctx.projectId,
      entry.id,
      toolDef.name,
      effectiveInput,
      ctx.sessionId,
      ctx.signal,
    )
    const structuredContent = buildPresentationMeta(deps.runtime.environmentId, ctx.projectId, entry, toolDef, callId)
    return jsonToolReply(result ?? { ok: true }, false, structuredContent)
  } catch (error) {
    return jsonToolReply({ error: error instanceof Error ? error.message : String(error) }, true)
  }
}

export async function executeMiniappOpen(
  ctx: MiniappToolCallContext,
  args: { appId: string },
  deps: Pick<MiniappToolExecutorDeps, 'runtime' | 'openControllerView'>,
): Promise<MiniappToolReply> {
  if (!args.appId) {
    return jsonToolReply({ error: 'appId is required' }, true)
  }
  try {
    const entry = await resolveAndAuthorizeApp(ctx, args.appId, deps.runtime)
    if (!deps.openControllerView) {
      return jsonToolReply({
        status: 'headless',
        appId: entry.id,
        name: entry.manifest.name,
        note: 'No desktop UI attached; tools remain callable.',
      })
    }
    const view = await deps.openControllerView({
      sessionId: ctx.sessionId,
      environmentId: deps.runtime.environmentId,
      projectId: ctx.projectId,
      appId: entry.id,
      name: entry.manifest.name,
      signal: ctx.signal,
    })
    if (view.headless || !view.opened) {
      return jsonToolReply({
        status: 'headless',
        appId: entry.id,
        name: entry.manifest.name,
        note: view.note ?? 'No desktop UI attached; tools remain callable.',
      })
    }
    return jsonToolReply({
      status: 'opened',
      environmentId: deps.runtime.environmentId,
      projectId: ctx.projectId,
      appId: entry.id,
      name: entry.manifest.name,
    })
  } catch (error) {
    return jsonToolReply({ error: error instanceof Error ? error.message : String(error) }, true)
  }
}
