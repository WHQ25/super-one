import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type {
  Webhook,
  WebhookConfirmItem,
  WebhookConfirmPayload,
  WebhookConfirmTargetView,
  WebhookMethod,
  WebhookTarget,
  WebhookTestRequest,
} from '@superone/shared/agent-types'
import {
  WEBHOOK_APPLY_DESCRIPTION,
  WEBHOOK_DELETE_DESCRIPTION,
  WEBHOOK_LIST_DESCRIPTION,
  WEBHOOK_TEST_DESCRIPTION,
} from '@superone/shared/superone-tool-descriptions'
import {
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  MAX_WEBHOOK_SCRIPT_CHARS,
  MAX_WEBHOOK_TIMEOUT_MS,
  generateWebhookHookId,
  generateWebhookSecret,
  isValidWebhookSecretName,
} from '@superone/runtime/webhooks'
import { getAutomation } from '../db/db-automations'
import {
  createWebhook,
  deleteWebhook,
  deleteWebhookSecret,
  getWebhook,
  listWebhookDeliveries,
  listWebhookSecretNames,
  listWebhooks,
  setWebhookSecret,
  updateWebhook,
} from '../db/db-webhooks'
import { getWebhookService, notifyWebhooksChanged, syncWebhookRoutes } from '../webhooks/webhook-service'
import type { BuiltInSuperoneToolDeps, SessionTitleSetter } from './superone-mcp-builtins'
import { webhookConfirms, type WebhookConfirmOutcome } from './webhook-confirm'

export type WebhookToolDeps = Pick<BuiltInSuperoneToolDeps, 'sessionId' | 'sessionHost' | 'signal'>

export interface WebhookListArgs {
  id?: string
  enabled?: boolean
  query?: string
}

export interface WebhookApplyArgs {
  action: 'create' | 'update'
  id?: string
  name?: string
  description?: string
  enabled?: boolean
  methods?: WebhookMethod[]
  script?: string
  secretNames?: string[]
  generateSecrets?: string[]
  targets?: WebhookTarget[]
  timeoutMs?: number
  cooldownSeconds?: number
  rotateHookId?: boolean
}

export interface WebhookDeleteArgs {
  ids: string[]
}

const VALID_METHODS = new Set<WebhookMethod>(['POST', 'GET', 'PUT', 'PATCH', 'DELETE'])

function toolResult(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }],
    ...(isError ? { isError: true as const } : {}),
  }
}

function parseSecretNameList(raw: unknown, field: string): string[] | { error: string } {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 20) {
    return { error: `${field} must be an array of at most 20 UPPER_SNAKE_CASE names.` }
  }
  const unique: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !isValidWebhookSecretName(item.trim())) {
      return { error: `${field} entries must use UPPER_SNAKE_CASE names (e.g. GITHUB_SECRET).` }
    }
    const clean = item.trim()
    if (!unique.includes(clean)) unique.push(clean)
  }
  return unique
}

function parseMethods(raw: unknown): WebhookMethod[] | { error: string } {
  if (raw === undefined) return ['POST']
  if (!Array.isArray(raw) || raw.length === 0) {
    return { error: 'methods must be a non-empty array of POST, GET, PUT, PATCH, or DELETE.' }
  }
  const out: WebhookMethod[] = []
  for (const item of raw) {
    const upper = typeof item === 'string' ? item.trim().toUpperCase() : ''
    if (!VALID_METHODS.has(upper as WebhookMethod)) {
      return { error: `Unsupported HTTP method: ${String(item)}` }
    }
    if (!out.includes(upper as WebhookMethod)) out.push(upper as WebhookMethod)
  }
  return out
}

function parseTargets(raw: unknown): WebhookTarget[] | { error: string } {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 50) {
    return { error: 'targets must be an array of at most 50 entries.' }
  }
  const out: WebhookTarget[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      return { error: 'Each target must be an object with key and automationId.' }
    }
    const rec = item as Record<string, unknown>
    const key = typeof rec.key === 'string' ? rec.key.trim() : ''
    const automationId = typeof rec.automationId === 'string' ? rec.automationId.trim() : ''
    if (!key || !automationId) {
      return { error: 'Each target requires non-empty key and automationId.' }
    }
    if (seen.has(key)) {
      return { error: `Duplicate target key: ${key}` }
    }
    seen.add(key)
    if (rec.concurrency !== undefined && rec.concurrency !== 'skip' && rec.concurrency !== 'queue-latest') {
      return { error: `Invalid target concurrency for ${key}: must be "skip" or "queue-latest".` }
    }
    out.push({
      key,
      automationId,
      ...(rec.concurrency === 'skip' || rec.concurrency === 'queue-latest' ? { concurrency: rec.concurrency } : {}),
    })
  }
  return out
}

function toTargetViews(targets: readonly WebhookTarget[]): WebhookConfirmTargetView[] {
  return targets.map((t) => {
    const automation = getAutomation(t.automationId)
    return {
      key: t.key,
      automationId: t.automationId,
      ...(automation ? { automationName: automation.name, projectPath: automation.projectPath } : {}),
      ...(t.concurrency ? { concurrency: t.concurrency } : {}),
    }
  })
}

async function webhookDetailResponse(webhook: Webhook) {
  const service = getWebhookService()
  const webhookUrl = service
    ? (service.getWebhookUrl(webhook.hookId) ?? (await service.ensureWebhookUrl(webhook.hookId).catch(() => null)))
    : null
  let configuredNames: string[] = []
  let recentDeliveries: unknown[] = []
  try {
    configuredNames = listWebhookSecretNames(webhook.id)
    recentDeliveries = listWebhookDeliveries(webhook.id, 10)
  } catch {
  }
  const configured = new Set(configuredNames)
  const secretStatus: Record<string, 'configured' | 'missing'> = {}
  for (const name of webhook.secretNames) {
    secretStatus[name] = configured.has(name) ? 'configured' : 'missing'
  }
  for (const name of configured) {
    if (!(name in secretStatus)) secretStatus[name] = 'configured'
  }
  return {
    id: webhook.id,
    hookId: webhook.hookId,
    name: webhook.name,
    ...(webhook.description ? { description: webhook.description } : {}),
    enabled: webhook.enabled,
    methods: webhook.methods,
    script: webhook.script,
    secretNames: webhook.secretNames,
    secretStatus,
    targets: toTargetViews(webhook.targets),
    timeoutMs: webhook.timeoutMs,
    cooldownSeconds: webhook.cooldownSeconds,
    webhookUrl,
    relayConnected: service?.isRelayConnected() ?? false,
    recentDeliveries,
    createdAt: webhook.createdAt,
    updatedAt: webhook.updatedAt,
  }
}

async function requestWebhookConfirm(
  deps: WebhookToolDeps,
  payload: WebhookConfirmPayload,
  toolName: 'mcp__superone__webhook_apply' | 'mcp__superone__webhook_delete',
  input: Record<string, unknown>,
  riskLevel: 'medium' | 'high',
): Promise<WebhookConfirmOutcome | { error: string }> {
  const session = deps.sessionHost?.getSession(deps.sessionId) as SessionTitleSetter | null | undefined
  if (!session?.emitHostEvent) return { action: 'accept' }
  try {
    return await webhookConfirms.open(
      session,
      (requestId) => ({
        requestId,
        toolName,
        toolUseId: requestId,
        input,
        allowAlwaysAllow: false,
        requiresHumanApproval: true,
        serverName: 'superone',
        requestKind: 'webhook_confirm',
        webhookConfirm: payload,
        message: payload.operation === 'delete'
          ? `Delete ${payload.items.length} webhook(s)`
          : `${payload.operation === 'create' ? 'Create' : 'Update'} webhook "${payload.items[0]?.name ?? ''}"`,
        subtitle: payload.items.map((item) => item.name).slice(0, 6).join(', '),
        riskLevel,
      }),
      { signal: deps.signal, abortError: () => new Error('Webhook action cancelled') },
    )
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

function applySecrets(
  webhookId: string,
  opts: { generateSecrets?: readonly string[]; confirmSecrets?: Record<string, string> },
): void {
  const existing = new Set(listWebhookSecretNames(webhookId))
  const newlyAdded: string[] = []
  try {
    if (opts.generateSecrets) {
      for (const name of opts.generateSecrets) {
        if (existing.has(name)) continue
        setWebhookSecret(webhookId, name, generateWebhookSecret())
        existing.add(name)
        newlyAdded.push(name)
      }
    }
    if (opts.confirmSecrets) {
      for (const [name, value] of Object.entries(opts.confirmSecrets)) {
        if (!isValidWebhookSecretName(name) || !value.trim()) continue
        const existedBefore = existing.has(name)
        setWebhookSecret(webhookId, name, value)
        if (!existedBefore) {
          existing.add(name)
          newlyAdded.push(name)
        }
      }
    }
  } catch (err) {
    for (const name of newlyAdded) {
      try {
        deleteWebhookSecret(webhookId, name)
      } catch {
      }
    }
    throw err
  }
}

export async function webhookListHandler(args: WebhookListArgs) {
  if (typeof args.id === 'string' && args.id.trim()) {
    const found = getWebhook(args.id.trim())
    if (!found) {
      return toolResult({ status: 'error', message: `Webhook not found: ${args.id.trim()}` }, true)
    }
    return toolResult({ status: 'ok', webhook: await webhookDetailResponse(found) })
  }

  let items = listWebhooks()
  if (typeof args.enabled === 'boolean') {
    items = items.filter((w) => w.enabled === args.enabled)
  }
  if (typeof args.query === 'string' && args.query.trim()) {
    const needle = args.query.trim().toLowerCase()
    items = items.filter(
      (w) => w.name.toLowerCase().includes(needle) || (w.description ?? '').toLowerCase().includes(needle),
    )
  }
  const service = getWebhookService()
  return toolResult({
    status: 'ok',
    total: items.length,
    relayConnected: service?.isRelayConnected() ?? false,
    webhooks: items.map((w) => ({
      id: w.id,
      hookId: w.hookId,
      name: w.name,
      ...(w.description ? { description: w.description } : {}),
      enabled: w.enabled,
      methods: w.methods,
      targetCount: w.targets.length,
      targets: toTargetViews(w.targets),
      webhookUrl: service?.getWebhookUrl(w.hookId) ?? null,
      updatedAt: w.updatedAt,
    })),
  })
}

export async function webhookApplyHandler(args: WebhookApplyArgs, deps: WebhookToolDeps) {
  if (args.action !== 'create' && args.action !== 'update') {
    return toolResult({ status: 'error', message: 'action must be "create" or "update".' }, true)
  }
  const generateSecrets = parseSecretNameList(args.generateSecrets, 'generateSecrets')
  if ('error' in generateSecrets) return toolResult({ status: 'error', message: generateSecrets.error }, true)

  if (args.action === 'create') {
    const name = typeof args.name === 'string' ? args.name.trim() : ''
    const script = typeof args.script === 'string' ? args.script.trim() : ''
    if (!name) return toolResult({ status: 'error', message: 'name is required for create.' }, true)
    if (!script) return toolResult({ status: 'error', message: 'script is required for create.' }, true)
    if (script.length > MAX_WEBHOOK_SCRIPT_CHARS) {
      return toolResult({ status: 'error', message: `script must be <= ${MAX_WEBHOOK_SCRIPT_CHARS} characters.` }, true)
    }
    const methods = parseMethods(args.methods)
    if ('error' in methods) return toolResult({ status: 'error', message: methods.error }, true)
    const secretNames = parseSecretNameList(args.secretNames, 'secretNames')
    if ('error' in secretNames) return toolResult({ status: 'error', message: secretNames.error }, true)
    const targets = parseTargets(args.targets)
    if ('error' in targets) return toolResult({ status: 'error', message: targets.error }, true)
    const mergedSecretNames = [...new Set([...secretNames, ...generateSecrets])]
    const hookId = generateWebhookHookId()
    const timeoutMs = typeof args.timeoutMs === 'number'
      ? Math.max(100, Math.min(Math.round(args.timeoutMs), MAX_WEBHOOK_TIMEOUT_MS))
      : DEFAULT_WEBHOOK_TIMEOUT_MS
    const cooldownSeconds = typeof args.cooldownSeconds === 'number'
      ? Math.max(0, Math.min(Math.round(args.cooldownSeconds), 86_400))
      : 0

    const item: WebhookConfirmItem = {
      hookId,
      name,
      ...(args.description?.trim() ? { description: args.description.trim() } : {}),
      enabled: args.enabled !== false,
      methods,
      script,
      ...(mergedSecretNames.length > 0 ? { secretNames: mergedSecretNames } : {}),
      ...(targets.length > 0 ? { targets: toTargetViews(targets) } : {}),
      timeoutMs,
      cooldownSeconds,
    }
    const outcome = await requestWebhookConfirm(
      deps,
      { operation: 'create', items: [item] },
      'mcp__superone__webhook_apply',
      { action: 'create', name },
      'high',
    )
    if ('error' in outcome) return toolResult({ status: 'error', message: outcome.error }, true)
    if (outcome.action !== 'accept') {
      return toolResult({ status: 'cancelled', message: 'User did not approve webhook creation.' }, true)
    }

    const created = createWebhook({
      hookId,
      name,
      description: args.description,
      enabled: args.enabled,
      methods,
      script,
      secretNames: mergedSecretNames,
      targets,
      timeoutMs,
      cooldownSeconds,
    })
    try {
      applySecrets(created.id, { generateSecrets, confirmSecrets: outcome.webhookSecrets })
    } catch (err) {
      deleteWebhook(created.id)
      return toolResult({ status: 'error', message: err instanceof Error ? err.message : String(err) }, true)
    }
    notifyWebhooksChanged(created.id)
    await syncWebhookRoutes()
    return toolResult({ status: 'ok', action: 'create', webhook: await webhookDetailResponse(created) })
  }

  const id = typeof args.id === 'string' ? args.id.trim() : ''
  if (!id) return toolResult({ status: 'error', message: 'id is required for update.' }, true)
  const existing = getWebhook(id)
  if (!existing) return toolResult({ status: 'error', message: `Webhook not found: ${id}` }, true)

  const methods = args.methods !== undefined ? parseMethods(args.methods) : undefined
  if (methods && 'error' in methods) return toolResult({ status: 'error', message: methods.error }, true)
  const secretNames = args.secretNames !== undefined ? parseSecretNameList(args.secretNames, 'secretNames') : undefined
  if (secretNames && 'error' in secretNames) return toolResult({ status: 'error', message: secretNames.error }, true)
  const targets = args.targets !== undefined ? parseTargets(args.targets) : undefined
  if (targets && 'error' in targets) return toolResult({ status: 'error', message: targets.error }, true)
  if (args.script !== undefined) {
    const trimmed = args.script.trim()
    if (!trimmed) return toolResult({ status: 'error', message: 'script must be non-empty.' }, true)
    if (trimmed.length > MAX_WEBHOOK_SCRIPT_CHARS) {
      return toolResult({ status: 'error', message: `script must be <= ${MAX_WEBHOOK_SCRIPT_CHARS} characters.` }, true)
    }
  }

  const nextSecretNames = secretNames
    ? [...new Set([...secretNames, ...generateSecrets])]
    : generateSecrets.length > 0
      ? [...new Set([...existing.secretNames, ...generateSecrets])]
      : undefined
  const changes: Array<{ field: string; from?: string; to?: string }> = []
  if (args.name !== undefined && args.name.trim() !== existing.name) {
    changes.push({ field: 'name', from: existing.name, to: args.name.trim() })
  }
  if (args.enabled !== undefined && args.enabled !== existing.enabled) {
    changes.push({ field: 'enabled', from: String(existing.enabled), to: String(args.enabled) })
  }
  if (args.script !== undefined && args.script !== existing.script) {
    changes.push({ field: 'script', from: `${existing.script.length} chars`, to: `${args.script.length} chars` })
  }
  if (targets !== undefined) {
    changes.push({ field: 'targets', from: `${existing.targets.length} targets`, to: `${targets.length} targets` })
  }
  if (args.rotateHookId) {
    changes.push({ field: 'hookId', from: existing.hookId, to: '(rotated)' })
  }

  const service = getWebhookService()
  const item: WebhookConfirmItem = {
    id: existing.id,
    hookId: existing.hookId,
    name: args.name?.trim() || existing.name,
    description: args.description !== undefined ? args.description : existing.description,
    enabled: args.enabled ?? existing.enabled,
    methods: methods ?? existing.methods,
    script: args.script ?? existing.script,
    secretNames: nextSecretNames ?? existing.secretNames,
    targets: toTargetViews(targets ?? existing.targets),
    webhookUrl: service?.getWebhookUrl(existing.hookId) ?? undefined,
    timeoutMs: args.timeoutMs ?? existing.timeoutMs,
    cooldownSeconds: args.cooldownSeconds ?? existing.cooldownSeconds,
  }
  const outcome = await requestWebhookConfirm(
    deps,
    { operation: 'update', items: [item], ...(changes.length > 0 ? { changes } : {}) },
    'mcp__superone__webhook_apply',
    { action: 'update', id: existing.id, name: item.name },
    args.script !== undefined ? 'high' : 'medium',
  )
  if ('error' in outcome) return toolResult({ status: 'error', message: outcome.error }, true)
  if (outcome.action !== 'accept') {
    return toolResult({ status: 'cancelled', message: 'User did not approve webhook update.' }, true)
  }

  const updated = updateWebhook(id, {
    ...(args.name !== undefined ? { name: args.name } : {}),
    ...(args.description !== undefined ? { description: args.description } : {}),
    ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
    ...(methods ? { methods } : {}),
    ...(args.script !== undefined ? { script: args.script } : {}),
    ...(nextSecretNames ? { secretNames: nextSecretNames } : {}),
    ...(targets ? { targets } : {}),
    ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
    ...(args.cooldownSeconds !== undefined ? { cooldownSeconds: args.cooldownSeconds } : {}),
    ...(args.rotateHookId ? { rotateHookId: true } : {}),
  })
  if (!updated) return toolResult({ status: 'error', message: `Webhook not found: ${id}` }, true)
  applySecrets(updated.id, { generateSecrets, confirmSecrets: outcome.webhookSecrets })
  notifyWebhooksChanged(updated.id)
  await syncWebhookRoutes()
  return toolResult({ status: 'ok', action: 'update', webhook: await webhookDetailResponse(updated) })
}

export async function webhookDeleteHandler(args: WebhookDeleteArgs, deps: WebhookToolDeps) {
  const ids = Array.isArray(args.ids) ? [...new Set(args.ids.map((i) => String(i).trim()).filter(Boolean))] : []
  if (ids.length === 0) return toolResult({ status: 'error', message: 'ids must be a non-empty array.' }, true)
  const found: Webhook[] = []
  const notFound: string[] = []
  for (const id of ids) {
    const wh = getWebhook(id)
    if (wh) found.push(wh)
    else notFound.push(id)
  }
  if (found.length === 0) {
    return toolResult({ status: 'error', message: 'No matching webhooks found.', notFound }, true)
  }

  const outcome = await requestWebhookConfirm(
    deps,
    {
      operation: 'delete',
      items: found.map((w) => ({
        id: w.id,
        hookId: w.hookId,
        name: w.name,
        description: w.description,
        enabled: w.enabled,
        targets: toTargetViews(w.targets),
      })),
    },
    'mcp__superone__webhook_delete',
    { ids: found.map((w) => w.id) },
    'high',
  )
  if ('error' in outcome) return toolResult({ status: 'error', message: outcome.error }, true)
  if (outcome.action !== 'accept') {
    return toolResult({ status: 'cancelled', message: 'User did not approve webhook deletion.' }, true)
  }

  const deleted: Array<{ id: string; name: string }> = []
  for (const w of found) {
    if (deleteWebhook(w.id)) {
      deleted.push({ id: w.id, name: w.name })
      notifyWebhooksChanged(w.id)
    }
  }
  await syncWebhookRoutes()
  return toolResult({
    status: 'ok',
    deleted,
    ...(notFound.length > 0 ? { notFound } : {}),
  })
}

export async function webhookTestHandler(args: WebhookTestRequest) {
  const service = getWebhookService()
  if (!service) {
    return toolResult({ status: 'error', message: 'Webhook service is not initialized.' }, true)
  }
  const result = await service.testWebhook(args)
  return toolResult(
    {
      status: result.ok ? 'ok' : 'error',
      ...result,
    },
    !result.ok,
  )
}

export function registerWebhookTools(server: McpServer, deps: BuiltInSuperoneToolDeps): void {
  const targetSchema = z.object({
    key: z.string(),
    automationId: z.string(),
    concurrency: z.enum(['skip', 'queue-latest']).optional(),
  })

  server.registerTool(
    'webhook_list',
    {
      description: WEBHOOK_LIST_DESCRIPTION,
      inputSchema: {
        id: z.string().optional(),
        enabled: z.boolean().optional(),
        query: z.string().optional(),
      },
    },
    (args) => webhookListHandler(args as WebhookListArgs),
  )

  server.registerTool(
    'webhook_apply',
    {
      description: WEBHOOK_APPLY_DESCRIPTION,
      inputSchema: {
        action: z.enum(['create', 'update']),
        id: z.string().optional(),
        name: z.string().optional(),
        description: z.string().optional(),
        enabled: z.boolean().optional(),
        methods: z.array(z.enum(['POST', 'GET', 'PUT', 'PATCH', 'DELETE'])).optional(),
        script: z.string().optional(),
        secretNames: z.array(z.string()).optional(),
        generateSecrets: z.array(z.string()).optional(),
        targets: z.array(targetSchema).optional(),
        timeoutMs: z.number().int().min(100).max(MAX_WEBHOOK_TIMEOUT_MS).optional(),
        cooldownSeconds: z.number().int().min(0).max(86400).optional(),
        rotateHookId: z.boolean().optional(),
      },
    },
    (args) => webhookApplyHandler(args as WebhookApplyArgs, deps),
  )

  server.registerTool(
    'webhook_delete',
    {
      description: WEBHOOK_DELETE_DESCRIPTION,
      inputSchema: {
        ids: z.array(z.string()).min(1).max(20),
      },
    },
    (args) => webhookDeleteHandler(args as WebhookDeleteArgs, deps),
  )

  server.registerTool(
    'webhook_test',
    {
      description: WEBHOOK_TEST_DESCRIPTION,
      inputSchema: {
        webhookId: z.string().optional(),
        script: z.string().optional(),
        method: z.enum(['POST', 'GET', 'PUT', 'PATCH', 'DELETE']).optional(),
        path: z.string().optional(),
        query: z.record(z.string(), z.string()).optional(),
        headers: z.record(z.string(), z.string()).optional(),
        body: z.string().optional(),
        testSecrets: z.record(z.string(), z.string()).optional(),
        targets: z.array(targetSchema).optional(),
        timeoutMs: z.number().int().min(100).max(MAX_WEBHOOK_TIMEOUT_MS).optional(),
      },
    },
    (args) => webhookTestHandler(args as WebhookTestRequest),
  )
}
