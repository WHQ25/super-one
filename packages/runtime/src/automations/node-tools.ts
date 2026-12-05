import { superoneBareToolName } from '@superone/shared/superone-host-owned-tools'
import {
  AUTOMATION_LIST_DEFAULT_LIMIT,
  AUTOMATION_LIST_MAX_LIMIT,
  clampLimit,
  isRecord,
  mergeAgentConfig,
  withAgentDefaults,
  type AutomationToolName,
} from './tool-parsers'
import {
  automationConfirmSubtitle,
  automationDetailPayload,
  automationListRow,
  summarizeAutomationConfirm,
} from './tool-views'
import {
  consumeNodeAutomationConfirmOverride,
  nodeAutomationToolResult,
  nodeAutomationToonResult,
  ownBotSession,
  prepareNodeAutomationApply,
  prepareNodeAutomationDelete,
  sameNodeProject,
  storeNodeAutomationConfirmOverride,
  type NodeAutomationAuthorization,
  type NodeAutomationToolContext,
  type NodeAutomationToolReply,
} from './node-tool-prepare'

export {
  _resetNodeAutomationOverridesForTests,
  consumeNodeAutomationConfirmOverride,
  storeNodeAutomationConfirmOverride,
  type NodeAutomationAuthorization,
  type NodeAutomationConfirmDecision,
  type NodeAutomationConfirmRequest,
  type NodeAutomationSession,
  type NodeAutomationToolContext,
  type NodeAutomationToolReply,
} from './node-tool-prepare'

export async function gateNodeAutomationCall(
  ctx: NodeAutomationToolContext,
  toolName: string,
  args: Record<string, unknown>,
  opts: { signal?: AbortSignal; defaultToNo?: boolean; decisionReason?: string } = {},
): Promise<NodeAutomationAuthorization> {
  const bare = superoneBareToolName(toolName)
  if (bare === 'automation_apply') {
    const prepared = prepareNodeAutomationApply(args, ctx)
    if ('error' in prepared || prepared.bot) return { status: 'allowed' }
    try {
      const outcome = await ctx.confirm({
        toolName: 'mcp__superone__automation_apply',
        payload: prepared.payload,
        input: prepared.confirmInput,
        message: summarizeAutomationConfirm(prepared.payload),
        subtitle: automationConfirmSubtitle(prepared.payload),
        riskLevel: 'medium',
        ...(opts.defaultToNo !== undefined ? { defaultToNo: opts.defaultToNo } : {}),
        ...(opts.decisionReason ? { decisionReason: opts.decisionReason } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      })
      if (outcome.action === 'accept') {
        if (outcome.agentConfig !== undefined || outcome.enabled !== undefined) {
          storeNodeAutomationConfirmOverride(
            ctx.session.sessionId,
            prepared.kind === 'create'
              ? {
                  action: 'create',
                  name: prepared.data.name,
                  ...(outcome.agentConfig ? { agentConfig: outcome.agentConfig } : {}),
                  ...(outcome.enabled !== undefined ? { enabled: outcome.enabled } : {}),
                }
              : {
                  action: 'update',
                  id: prepared.id,
                  ...(outcome.agentConfig ? { agentConfig: outcome.agentConfig } : {}),
                  ...(outcome.enabled !== undefined ? { enabled: outcome.enabled } : {}),
                },
          )
        }
        return { status: 'allowed' }
      }
      return outcome.action === 'cancel'
        ? { status: 'cancelled', reason: prepared.kind === 'create' ? 'User cancelled automation create.' : 'User cancelled automation update.' }
        : { status: 'rejected', reason: prepared.kind === 'create' ? 'User did not approve automation create.' : 'User did not approve automation update.' }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      return opts.signal?.aborted || /timed out|cancelled/i.test(reason)
        ? { status: 'cancelled', reason }
        : { status: 'rejected', reason }
    }
  }

  if (bare === 'automation_delete') {
    const prepared = prepareNodeAutomationDelete(args, ctx)
    if ('error' in prepared || 'notFoundResult' in prepared || prepared.isSelfBotRoutine) {
      return { status: 'allowed' }
    }
    try {
      const outcome = await ctx.confirm({
        toolName: 'mcp__superone__automation_delete',
        payload: prepared.payload,
        input: prepared.confirmInput,
        message: summarizeAutomationConfirm(prepared.payload),
        subtitle: automationConfirmSubtitle(prepared.payload),
        riskLevel: 'high',
        ...(opts.defaultToNo !== undefined ? { defaultToNo: opts.defaultToNo } : {}),
        ...(opts.decisionReason ? { decisionReason: opts.decisionReason } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      })
      if (outcome.action === 'accept') return { status: 'allowed' }
      return outcome.action === 'cancel'
        ? { status: 'cancelled', reason: 'User cancelled automation deletion.' }
        : { status: 'rejected', reason: 'User did not approve automation deletion.' }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      return opts.signal?.aborted || /timed out|cancelled/i.test(reason)
        ? { status: 'cancelled', reason }
        : { status: 'rejected', reason }
    }
  }

  return { status: 'allowed' }
}

function handleNodeAutomationList(
  rawArgs: unknown,
  ctx: Pick<NodeAutomationToolContext, 'store' | 'session'>,
): NodeAutomationToolReply {
  const args = isRecord(rawArgs) ? rawArgs : {}
  const caller = ownBotSession(ctx.session)
  const namedBotId = typeof args.botId === 'string' && args.botId.trim() ? args.botId.trim() : undefined
  if (namedBotId && (!caller || namedBotId !== caller.botId)) {
    return nodeAutomationToolResult({ status: 'error', message: 'A bot manages only its own routines.' }, true)
  }

  const id = typeof args.id === 'string' ? args.id.trim() : ''
  if (id) {
    const found = ctx.store.get(id)
    if (!found || !sameNodeProject(found, ctx.session)) {
      return nodeAutomationToolResult(
        {
          status: 'error',
          message: `Automation not found in current project: ${id}. Call automation_list without id to discover ids.`,
        },
        true,
      )
    }
    return nodeAutomationToolResult({ status: 'ok', automation: automationDetailPayload(found) })
  }

  let items = ctx.store.listForProject(ctx.session.projectId, ctx.session.projectPath)
  if (namedBotId) {
    items = items.filter((a) => a.botId === namedBotId)
  }
  if (typeof args.enabled === 'boolean') {
    items = items.filter((a) => a.enabled === args.enabled)
  }
  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
  if (query) {
    items = items.filter((a) => a.name.toLowerCase().includes(query))
  }

  const limit = clampLimit(args.limit, AUTOMATION_LIST_DEFAULT_LIMIT, AUTOMATION_LIST_MAX_LIMIT)
  const offset = typeof args.offset === 'number' && Number.isFinite(args.offset)
    ? Math.max(0, Math.floor(args.offset))
    : 0
  const total = items.length
  const page = items.slice(offset, offset + limit)

  return nodeAutomationToonResult({
    status: 'ok',
    count: page.length,
    total,
    offset,
    limit,
    hasMore: offset + page.length < total,
    automations: page.map(automationListRow),
  })
}

function handleNodeAutomationApply(
  rawArgs: unknown,
  ctx: Pick<NodeAutomationToolContext, 'store' | 'session'>,
): NodeAutomationToolReply {
  const prepared = prepareNodeAutomationApply(rawArgs, ctx)
  if ('error' in prepared) return prepared.error

  if (prepared.kind === 'create') {
    const { data, wantEnabled, bot } = prepared
    const override = consumeNodeAutomationConfirmOverride(ctx.session.sessionId, { action: 'create', name: data.name })
    if (override?.agentConfig) {
      data.agentConfig = withAgentDefaults(mergeAgentConfig(data.agentConfig, override.agentConfig))
    }
    const finalEnabled = override?.enabled !== undefined ? override.enabled : wantEnabled
    try {
      const created = ctx.store.create(
        ctx.session.projectId,
        ctx.session.projectPath,
        data,
        bot ?? undefined,
      )
      if (!finalEnabled) {
        const disabled = ctx.store.update(created.id, { enabled: false })
        if (!disabled || disabled.enabled !== false) {
          ctx.store.delete(created.id)
          return nodeAutomationToolResult(
            {
              status: 'error',
              message: 'Created automation but failed to set enabled=false; rolled back the create.',
            },
            true,
          )
        }
        return nodeAutomationToolResult({ status: 'ok', action: 'create', automation: automationDetailPayload(disabled) })
      }
      return nodeAutomationToolResult({ status: 'ok', action: 'create', automation: automationDetailPayload(created) })
    } catch (err) {
      return nodeAutomationToolResult({ status: 'error', message: err instanceof Error ? err.message : String(err) }, true)
    }
  }

  const { id, existing, patch, bot } = prepared
  const override = consumeNodeAutomationConfirmOverride(ctx.session.sessionId, { action: 'update', id })
  if (override?.agentConfig) {
    patch.agentConfig = withAgentDefaults(
      mergeAgentConfig(patch.agentConfig ?? existing.agentConfig, override.agentConfig),
    )
  }
  if (override?.enabled !== undefined) {
    patch.enabled = override.enabled
  }
  try {
    const updated = ctx.store.update(
      id,
      patch,
      bot && patch.runTarget ? { runTarget: patch.runTarget } : undefined,
    )
    if (!updated) {
      return nodeAutomationToolResult({ status: 'error', message: `Automation not found: ${id}` }, true)
    }
    return nodeAutomationToolResult({ status: 'ok', action: 'update', automation: automationDetailPayload(updated) })
  } catch (err) {
    return nodeAutomationToolResult({ status: 'error', message: err instanceof Error ? err.message : String(err) }, true)
  }
}

function handleNodeAutomationDelete(
  rawArgs: unknown,
  ctx: Pick<NodeAutomationToolContext, 'store' | 'session'>,
): NodeAutomationToolReply {
  const prepared = prepareNodeAutomationDelete(rawArgs, ctx)
  if ('error' in prepared) return prepared.error
  if ('notFoundResult' in prepared) return prepared.notFoundResult

  const { found, notFound, wrongProject } = prepared
  const deleted: Array<{ id: string; name: string }> = []
  const failed: Array<{ id: string; name: string; error: string }> = []
  for (const a of found) {
    try {
      const ok = ctx.store.delete(a.id)
      if (ok) deleted.push({ id: a.id, name: a.name })
      else failed.push({ id: a.id, name: a.name, error: 'not found at delete time' })
    } catch (err) {
      failed.push({ id: a.id, name: a.name, error: err instanceof Error ? err.message : String(err) })
    }
  }
  const status = failed.length === 0 ? 'ok' : deleted.length === 0 ? 'error' : 'partial'
  return nodeAutomationToolResult(
    {
      status,
      deleted,
      ...(failed.length > 0 ? { failed } : {}),
      ...(notFound.length > 0 ? { notFound } : {}),
      ...(wrongProject.length > 0 ? { wrongProject } : {}),
    },
    status === 'error',
  )
}

export async function executeNodeAutomationTool(
  toolName: AutomationToolName,
  args: unknown,
  ctx: Pick<NodeAutomationToolContext, 'store' | 'session'>,
): Promise<NodeAutomationToolReply> {
  if (toolName === 'automation_list') return handleNodeAutomationList(args, ctx)
  if (toolName === 'automation_apply') return handleNodeAutomationApply(args, ctx)
  return handleNodeAutomationDelete(args, ctx)
}
