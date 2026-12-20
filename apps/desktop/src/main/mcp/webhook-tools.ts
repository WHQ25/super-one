import { basename, isAbsolute, relative, resolve } from 'node:path'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import {
  WEBHOOK_VERIFIER_PRESETS,
  type Webhook,
  type WebhookConfirmItem,
  type WebhookConfirmPayload,
  type WebhookConfirmTargetView,
  type WebhookMethod,
  type WebhookTarget,
  type WebhookVerifierConfig,
  type WebhookVerifierPreset,
} from '@superone/shared/agent-types'
import {
  WEBHOOK_APPLY_DESCRIPTION,
  WEBHOOK_DELETE_DESCRIPTION,
  WEBHOOK_LIST_DESCRIPTION,
} from '@superone/shared/superone-tool-descriptions'
import {
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  MAX_WEBHOOK_TIMEOUT_MS,
  generateWebhookHookId,
  generateWebhookSecret,
  isValidWebhookSecretName,
  isWebhookProjectDirectory,
  readWebhookDirectory,
} from '@superone/runtime/webhooks'
import { getProjectId } from '../recent-folders'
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
  path?: string
  name?: string
  description?: string
  methods?: WebhookMethod[]
  verifier?: WebhookVerifierConfig
  secretNames?: string[]
  targets?: WebhookTarget[]
  timeoutMs?: number
  cooldownSeconds?: number
  enabled?: boolean
  secrets?: Record<string, string>
  generateSecrets?: string[]
  rotateHookId?: boolean
}

export interface WebhookDeleteArgs {
  ids: string[]
}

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

function toTargetViews(targets: readonly WebhookTarget[]): WebhookConfirmTargetView[] {
  return targets.map((t) => {
    const automation = t.environmentId ? undefined : getAutomation(t.automationId)
    return {
      key: t.key,
      automationId: t.automationId,
      ...(t.environmentId ? { environmentId: t.environmentId } : {}),
      ...(automation ? { automationName: automation.name, projectPath: automation.projectPath } : {}),
      ...(t.concurrency ? { concurrency: t.concurrency } : {}),
    }
  })
}

async function webhookDetailResponse(webhook: Webhook) {
  const service = getWebhookService()
  const resolved = service
    ? await service.resolveWebhookUrl(webhook.hookId).catch(() => ({
        webhookUrl: null,
        webhookUrlStatus: 'mint_failed' as const,
        webhookUrlError: undefined,
      }))
    : { webhookUrl: null, webhookUrlStatus: 'remote_unconfigured' as const, webhookUrlError: undefined }
  let configuredNames: string[] = []
  let recentDeliveries: unknown[] = []
  try {
    configuredNames = listWebhookSecretNames(webhook.id)
    recentDeliveries = listWebhookDeliveries(webhook.id, 10).map((entry) => ({
      deliveryId: entry.deliveryId,
      method: entry.method,
      status: entry.status,
      httpStatus: entry.httpStatus,
      durationMs: entry.durationMs,
      receivedAt: entry.receivedAt,
    }))
  } catch {
    // Detail still returns when the secret store or delivery log is unavailable.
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
    verifier: webhook.verifier ?? { preset: 'none' },
    ...(webhook.source ? { source: webhook.source } : {}),
    secretNames: webhook.secretNames,
    secretStatus,
    targets: toTargetViews(webhook.targets),
    timeoutMs: webhook.timeoutMs,
    cooldownSeconds: webhook.cooldownSeconds,
    webhookUrl: resolved.webhookUrl,
    relayConnected: service?.isRelayConnected() ?? false,
    webhookUrlStatus: resolved.webhookUrlStatus,
    ...(resolved.webhookUrlError ? { webhookUrlError: resolved.webhookUrlError } : {}),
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
  if (!session?.emitHostEvent) return { error: 'Webhook confirmation is unavailable.' }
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
  opts: {
    generateSecrets?: readonly string[]
    secrets?: Record<string, string>
    confirmSecrets?: Record<string, string>
    declared?: readonly string[]
  },
): void {
  const allowed = opts.declared ? new Set(opts.declared) : null
  const accept = (name: string) => !allowed || allowed.has(name)
  const existing = new Set(listWebhookSecretNames(webhookId))
  const newlyAdded: string[] = []
  const write = (name: string, value: string) => {
    if (!accept(name) || !isValidWebhookSecretName(name) || !value.trim()) return
    const existedBefore = existing.has(name)
    setWebhookSecret(webhookId, name, value)
    if (!existedBefore) {
      existing.add(name)
      newlyAdded.push(name)
    }
  }
  try {
    for (const name of opts.generateSecrets ?? []) {
      if (existing.has(name) || !accept(name)) continue
      write(name, generateWebhookSecret())
    }
    for (const [name, value] of Object.entries(opts.secrets ?? {})) write(name, value)
    for (const [name, value] of Object.entries(opts.confirmSecrets ?? {})) write(name, value)
  } catch (err) {
    for (const name of newlyAdded) {
      try {
        deleteWebhookSecret(webhookId, name)
      } catch {
        // Keep rolling back the other new secrets, then rethrow the original error.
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
      verifier: w.verifier ?? { preset: 'none' },
      targetCount: w.targets.length,
      targets: toTargetViews(w.targets),
      ...(w.source ? { source: { status: w.source.status, path: w.source.path, directory: w.source.directory } } : {}),
      webhookUrl: service?.getWebhookUrl(w.hookId) ?? null,
      updatedAt: w.updatedAt,
    })),
  })
}

function currentProjectPath(deps: WebhookToolDeps): string | null {
  return deps.sessionHost?.getSession(deps.sessionId)?.projectPath ?? null
}

function lookupProjectId(projectPath: string): string | null {
  try {
    return getProjectId(projectPath)
  } catch {
    return null
  }
}

function resolveApplyPath(projectPath: string, input: string): { directory: string; relativePath: string } | { error: string } {
  const trimmed = input.trim()
  if (!trimmed) return { error: 'path is required.' }
  const directory = isAbsolute(trimmed) ? resolve(trimmed) : resolve(projectPath, trimmed)
  const rel = relative(projectPath, directory)
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || !isWebhookProjectDirectory(projectPath, directory)) {
    return { error: 'Webhook handler directory must exist inside the current project.' }
  }
  return { directory, relativePath: rel.split('\\').join('/') }
}

function linkedWebhook(directory: string): Webhook | undefined {
  const resolved = resolve(directory)
  return listWebhooks().find((webhook) => webhook.source?.directory && resolve(webhook.source.directory) === resolved)
}

function secretValues(raw: unknown): Record<string, string> | { error: string } {
  if (raw === undefined) return {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'secrets must be an object of name to value.' }
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidWebhookSecretName(key)) return { error: `Invalid secret name: ${key}` }
    if (typeof value !== 'string' || !value.trim()) return { error: `Secret ${key} must be a non-empty string.` }
    out[key] = value
  }
  return out
}

function unknownSecretNames(names: readonly string[], declared: readonly string[]): string | null {
  const allowed = new Set(declared)
  const unknown = names.filter((name) => !allowed.has(name))
  return unknown.length > 0 ? `Declare ${unknown.join(', ')} in secretNames before setting a value.` : null
}

function isFieldError(value: unknown): value is { error: string } {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { error?: unknown }).error === 'string')
}

function parseOptionalText(raw: unknown, field: string, allowEmpty = false): string | undefined | { error: string } {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') return { error: `${field} must be a string.` }
  const trimmed = raw.trim()
  if (!trimmed && !allowEmpty) return { error: `${field} must be a non-empty string.` }
  return trimmed
}

function parseMethods(raw: unknown): WebhookMethod[] | undefined | { error: string } {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length === 0) {
    return { error: 'methods must be a non-empty array of POST, GET, PUT, PATCH, or DELETE.' }
  }
  const allowed = new Set<WebhookMethod>(['POST', 'GET', 'PUT', 'PATCH', 'DELETE'])
  const out: WebhookMethod[] = []
  for (const item of raw) {
    const upper = typeof item === 'string' ? item.trim().toUpperCase() : ''
    if (!allowed.has(upper as WebhookMethod)) return { error: `Unsupported HTTP method: ${String(item)}` }
    if (!out.includes(upper as WebhookMethod)) out.push(upper as WebhookMethod)
  }
  return out
}

function parseTargets(raw: unknown): WebhookTarget[] | undefined | { error: string } {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) return { error: 'targets must be an array.' }
  const out: WebhookTarget[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') return { error: 'Each target must be an object with key and automationId.' }
    const rec = item as Record<string, unknown>
    const key = typeof rec.key === 'string' ? rec.key.trim() : ''
    const automationId = typeof rec.automationId === 'string' ? rec.automationId.trim() : ''
    if (!key || !automationId) return { error: 'Each target requires non-empty key and automationId.' }
    if (seen.has(key)) return { error: `Duplicate target key: ${key}` }
    seen.add(key)
    if (rec.concurrency !== undefined && rec.concurrency !== 'skip' && rec.concurrency !== 'queue-latest') {
      return { error: `Invalid target concurrency for ${key}.` }
    }
    if (rec.environmentId !== undefined && typeof rec.environmentId !== 'string') {
      return { error: `Invalid target environmentId for ${key}.` }
    }
    const environmentId = typeof rec.environmentId === 'string' && rec.environmentId.trim() ? rec.environmentId.trim() : undefined
    out.push({
      key,
      automationId,
      ...(environmentId ? { environmentId } : {}),
      ...(rec.concurrency === 'skip' || rec.concurrency === 'queue-latest' ? { concurrency: rec.concurrency } : {}),
    })
  }
  return out
}

function parseBoundedInt(raw: unknown, field: string, min: number, max: number): number | undefined | { error: string } {
  if (raw === undefined) return undefined
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return { error: `${field} must be an integer.` }
  if (raw < min || raw > max) return { error: `${field} must be between ${min} and ${max}.` }
  return raw
}

const VALID_VERIFIER_PRESETS = new Set<WebhookVerifierPreset>(WEBHOOK_VERIFIER_PRESETS)

function parseVerifierArg(raw: unknown): WebhookVerifierConfig | undefined | { error: string } {
  if (raw === undefined) return undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'verifier must be an object with a preset.' }
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj.preset !== 'string' || !VALID_VERIFIER_PRESETS.has(obj.preset as WebhookVerifierPreset)) {
    return { error: `verifier.preset must be one of: ${WEBHOOK_VERIFIER_PRESETS.join(', ')}.` }
  }
  const secretName = parseOptionalText(obj.secretName, 'verifier.secretName')
  if (isFieldError(secretName)) return secretName
  if (secretName && !isValidWebhookSecretName(secretName)) {
    return { error: 'verifier.secretName must use UPPER_SNAKE_CASE.' }
  }
  const headerName = parseOptionalText(obj.headerName, 'verifier.headerName')
  if (isFieldError(headerName)) return headerName
  const prefix = typeof obj.prefix === 'string' ? obj.prefix : undefined
  if (obj.encoding !== undefined && obj.encoding !== 'hex' && obj.encoding !== 'base64') {
    return { error: 'verifier.encoding must be "hex" or "base64".' }
  }
  const toleranceSeconds = parseBoundedInt(obj.toleranceSeconds, 'verifier.toleranceSeconds', 10, 3600)
  if (isFieldError(toleranceSeconds)) return toleranceSeconds
  return {
    preset: obj.preset as WebhookVerifierPreset,
    ...(secretName ? { secretName } : {}),
    ...(headerName ? { headerName } : {}),
    ...(prefix ? { prefix } : {}),
    ...(obj.encoding === 'hex' || obj.encoding === 'base64' ? { encoding: obj.encoding } : {}),
    ...(toleranceSeconds !== undefined ? { toleranceSeconds } : {}),
  }
}

interface ParsedApplyConfig {
  name?: string
  description?: string
  methods?: WebhookMethod[]
  verifier?: WebhookVerifierConfig
  secretNames?: string[]
  targets?: WebhookTarget[]
  timeoutMs?: number
  cooldownSeconds?: number
}

function parseApplyConfig(args: WebhookApplyArgs): ParsedApplyConfig | { error: string } {
  const name = parseOptionalText(args.name, 'name')
  if (isFieldError(name)) return name
  const description = parseOptionalText(args.description, 'description', true)
  if (isFieldError(description)) return description
  const methods = parseMethods(args.methods)
  if (isFieldError(methods)) return methods
  const verifier = parseVerifierArg(args.verifier)
  if (isFieldError(verifier)) return verifier
  const secretNames = args.secretNames === undefined ? undefined : parseSecretNameList(args.secretNames, 'secretNames')
  if (isFieldError(secretNames)) return secretNames
  const targets = parseTargets(args.targets)
  if (isFieldError(targets)) return targets
  const timeoutMs = parseBoundedInt(args.timeoutMs, 'timeoutMs', 100, MAX_WEBHOOK_TIMEOUT_MS)
  if (isFieldError(timeoutMs)) return timeoutMs
  const cooldownSeconds = parseBoundedInt(args.cooldownSeconds, 'cooldownSeconds', 0, 86_400)
  if (isFieldError(cooldownSeconds)) return cooldownSeconds
  return {
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(methods !== undefined ? { methods } : {}),
    ...(verifier !== undefined ? { verifier } : {}),
    ...(secretNames !== undefined ? { secretNames } : {}),
    ...(targets !== undefined ? { targets } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(cooldownSeconds !== undefined ? { cooldownSeconds } : {}),
  }
}

function confirmItem(webhook: { name: string; description?: string; enabled: boolean; methods: Webhook['methods']; secretNames: string[]; targets: WebhookTarget[]; timeoutMs: number; cooldownSeconds: number; source?: Webhook['source'] }, extra: Partial<WebhookConfirmItem> = {}): WebhookConfirmItem {
  return {
    name: webhook.name,
    ...(webhook.description ? { description: webhook.description } : {}),
    enabled: webhook.enabled,
    methods: webhook.methods,
    ...(webhook.source?.path ? { sourcePath: webhook.source.path } : {}),
    ...(webhook.secretNames.length > 0 ? { secretNames: webhook.secretNames } : {}),
    ...(webhook.targets.length > 0 ? { targets: toTargetViews(webhook.targets) } : {}),
    timeoutMs: webhook.timeoutMs,
    cooldownSeconds: webhook.cooldownSeconds,
    ...extra,
  }
}

export async function webhookApplyHandler(args: WebhookApplyArgs, deps: WebhookToolDeps) {
  if (args.action !== 'create' && args.action !== 'update') {
    return toolResult({ status: 'error', message: 'action must be "create" or "update".' }, true)
  }
  const projectPath = currentProjectPath(deps)
  if (!projectPath) {
    return toolResult({ status: 'error', message: 'No project path for the current session. Open a project first.' }, true)
  }
  const generateSecrets = parseSecretNameList(args.generateSecrets, 'generateSecrets')
  if (isFieldError(generateSecrets)) return toolResult({ status: 'error', message: generateSecrets.error }, true)
  const secrets = secretValues(args.secrets)
  if (isFieldError(secrets)) return toolResult({ status: 'error', message: secrets.error }, true)
  const config = parseApplyConfig(args)
  if (isFieldError(config)) return toolResult({ status: 'error', message: config.error }, true)

  if (args.action === 'create') {
    if (typeof args.path !== 'string' || !args.path.trim()) {
      return toolResult({ status: 'error', message: 'path is required for create. Write a handler file first.' }, true)
    }
    const resolved = resolveApplyPath(projectPath, args.path)
    if ('error' in resolved) return toolResult({ status: 'error', message: resolved.error }, true)
    const read = readWebhookDirectory(resolved.directory)
    if (!read.ok) return toolResult({ status: 'error', message: read.error }, true)
    const existingLink = linkedWebhook(resolved.directory)
    if (existingLink) {
      return toolResult({
        status: 'error',
        message: `This directory is already linked as ${existingLink.id}. Call webhook_apply with action "update" and that id.`,
        id: existingLink.id,
      }, true)
    }
    const declared = config.secretNames ?? []
    const undeclared = unknownSecretNames([...Object.keys(secrets), ...generateSecrets], declared)
    if (undeclared) return toolResult({ status: 'error', message: undeclared }, true)
    const hookId = generateWebhookHookId()
    const projectId = lookupProjectId(projectPath)
    const name = config.name ?? basename(resolved.directory)
    const preview = confirmItem(
      {
        name,
        ...(config.description ? { description: config.description } : {}),
        enabled: args.enabled !== false,
        methods: config.methods ?? ['POST'],
        secretNames: declared,
        targets: config.targets ?? [],
        timeoutMs: config.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS,
        cooldownSeconds: config.cooldownSeconds ?? 0,
        source: {
          path: resolved.relativePath,
          directory: resolved.directory,
          handlerFile: read.handlerFile,
          status: 'ok',
          ...(projectId ? { projectId } : {}),
        },
      },
      { hookId },
    )
    const outcome = await requestWebhookConfirm(
      deps,
      { operation: 'create', items: [preview] },
      'mcp__superone__webhook_apply',
      { action: 'create', path: resolved.relativePath },
      'high',
    )
    if ('error' in outcome) return toolResult({ status: 'error', message: outcome.error }, true)
    if (outcome.action !== 'accept') {
      return toolResult({ status: 'cancelled', message: 'User did not approve webhook creation.' }, true)
    }
    let created: Webhook
    try {
      created = createWebhook({
        hookId,
        directory: resolved.directory,
        ...(projectId ? { projectId, relativePath: resolved.relativePath } : {}),
        enabled: args.enabled,
        name,
        ...(config.description !== undefined ? { description: config.description } : {}),
        ...(config.methods ? { methods: config.methods } : {}),
        ...(config.verifier ? { verifier: config.verifier } : {}),
        ...(config.secretNames ? { secretNames: config.secretNames } : {}),
        ...(config.targets ? { targets: config.targets } : {}),
        ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
        ...(config.cooldownSeconds !== undefined ? { cooldownSeconds: config.cooldownSeconds } : {}),
      })
    } catch (err) {
      return toolResult({ status: 'error', message: err instanceof Error ? err.message : String(err) }, true)
    }
    try {
      applySecrets(created.id, { generateSecrets, secrets, confirmSecrets: outcome.webhookSecrets, declared })
    } catch (err) {
      deleteWebhook(created.id)
      return toolResult({ status: 'error', message: err instanceof Error ? err.message : String(err) }, true)
    }
    notifyWebhooksChanged(created.id)
    await syncWebhookRoutes()
    return toolResult({ status: 'ok', action: 'create', webhook: await webhookDetailResponse(created) })
  }

  const id = typeof args.id === 'string' ? args.id.trim() : ''
  if (!id) return toolResult({ status: 'error', message: 'id is required for update. Call webhook_list first.' }, true)
  const existing = getWebhook(id)
  if (!existing) return toolResult({ status: 'error', message: `Webhook not found: ${id}` }, true)
  const configTouched = config.name !== undefined
    || config.description !== undefined
    || config.methods !== undefined
    || config.verifier !== undefined
    || config.secretNames !== undefined
    || config.targets !== undefined
    || config.timeoutMs !== undefined
    || config.cooldownSeconds !== undefined
  const hasChange = configTouched || args.enabled !== undefined || args.rotateHookId === true || args.path !== undefined || generateSecrets.length > 0 || Object.keys(secrets).length > 0
  if (!hasChange) {
    return toolResult({ status: 'error', message: 'update needs at least one of: path, name, description, methods, verifier, secretNames, targets, timeoutMs, cooldownSeconds, enabled, secrets, generateSecrets, rotateHookId.' }, true)
  }

  let nextDirectory = existing.source?.directory
  let nextRelative = existing.source?.path
  let nextProjectId = existing.source?.projectId
  if (args.path !== undefined) {
    const resolved = resolveApplyPath(projectPath, args.path)
    if ('error' in resolved) return toolResult({ status: 'error', message: resolved.error }, true)
    const read = readWebhookDirectory(resolved.directory)
    if (!read.ok) return toolResult({ status: 'error', message: read.error }, true)
    const other = linkedWebhook(resolved.directory)
    if (other && other.id !== existing.id) {
      return toolResult({ status: 'error', message: `This directory is already linked as ${other.id}.`, id: other.id }, true)
    }
    nextDirectory = resolved.directory
    nextRelative = resolved.relativePath
    nextProjectId = lookupProjectId(projectPath) ?? undefined
  }
  const declared = config.secretNames ?? existing.secretNames
  const undeclared = unknownSecretNames([...Object.keys(secrets), ...generateSecrets], declared)
  if (undeclared) return toolResult({ status: 'error', message: undeclared }, true)

  const nextName = config.name ?? existing.name
  const nextDescription = config.description !== undefined ? config.description : (existing.description ?? '')
  const nextMethods = config.methods ?? existing.methods
  const nextVerifier = config.verifier ?? existing.verifier ?? { preset: 'none' }
  const prevVerifier = existing.verifier ?? { preset: 'none' }
  const nextSecretNames = config.secretNames ?? existing.secretNames
  const nextTargets = config.targets ?? existing.targets
  const nextTimeout = config.timeoutMs ?? existing.timeoutMs
  const nextCooldown = config.cooldownSeconds ?? existing.cooldownSeconds
  const changes: Array<{ field: string; from?: string; to?: string }> = []
  if (nextName !== existing.name) changes.push({ field: 'name', from: existing.name, to: nextName })
  if (nextDescription !== (existing.description ?? '')) {
    changes.push({ field: 'description', from: existing.description, to: nextDescription })
  }
  if (JSON.stringify(nextMethods) !== JSON.stringify(existing.methods)) {
    changes.push({ field: 'methods', from: existing.methods.join(', '), to: nextMethods.join(', ') })
  }
  if (JSON.stringify(nextVerifier) !== JSON.stringify(prevVerifier)) {
    changes.push({ field: 'verifier', from: prevVerifier.preset, to: nextVerifier.preset })
  }
  if (JSON.stringify(nextSecretNames) !== JSON.stringify(existing.secretNames)) {
    changes.push({ field: 'secretNames', from: existing.secretNames.join(', '), to: nextSecretNames.join(', ') })
  }
  if (JSON.stringify(nextTargets) !== JSON.stringify(existing.targets)) {
    changes.push({ field: 'targets', from: JSON.stringify(existing.targets), to: JSON.stringify(nextTargets) })
  }
  if (nextTimeout !== existing.timeoutMs) changes.push({ field: 'timeoutMs', from: String(existing.timeoutMs), to: String(nextTimeout) })
  if (nextCooldown !== existing.cooldownSeconds) {
    changes.push({ field: 'cooldownSeconds', from: String(existing.cooldownSeconds), to: String(nextCooldown) })
  }
  if (args.enabled !== undefined && args.enabled !== existing.enabled) {
    changes.push({ field: 'enabled', from: String(existing.enabled), to: String(args.enabled) })
  }
  if (args.path !== undefined && nextRelative && nextRelative !== existing.source?.path) {
    changes.push({ field: 'path', from: existing.source?.path, to: nextRelative })
  }
  if (args.rotateHookId) changes.push({ field: 'hookId', from: existing.hookId, to: '(rotated)' })
  if (Object.keys(secrets).length > 0 || generateSecrets.length > 0) {
    changes.push({ field: 'secrets', to: [...Object.keys(secrets), ...generateSecrets].join(', ') })
  }
  const service = getWebhookService()
  const item = confirmItem({
    name: nextName,
    ...(nextDescription ? { description: nextDescription } : {}),
    enabled: args.enabled ?? existing.enabled,
    methods: nextMethods,
    secretNames: nextSecretNames,
    targets: nextTargets,
    timeoutMs: nextTimeout,
    cooldownSeconds: nextCooldown,
    source: {
      ...(existing.source?.projectId || nextProjectId ? { projectId: nextProjectId ?? existing.source?.projectId } : {}),
      path: nextRelative ?? existing.source?.path ?? '',
      directory: nextDirectory ?? existing.source?.directory ?? '',
      handlerFile: existing.source?.handlerFile ?? '',
      status: existing.source?.status ?? 'ok',
    },
  }, {
    id: existing.id,
    hookId: existing.hookId,
    webhookUrl: service?.getWebhookUrl(existing.hookId) ?? undefined,
  })
  const outcome = await requestWebhookConfirm(
    deps,
    { operation: 'update', items: [item], ...(changes.length > 0 ? { changes } : {}) },
    'mcp__superone__webhook_apply',
    { action: 'update', id: existing.id },
    args.rotateHookId || Object.keys(secrets).length > 0 || generateSecrets.length > 0 ? 'high' : 'medium',
  )
  if ('error' in outcome) return toolResult({ status: 'error', message: outcome.error }, true)
  if (outcome.action !== 'accept') {
    return toolResult({ status: 'cancelled', message: 'User did not approve webhook update.' }, true)
  }

  let updated: Webhook | undefined
  try {
    updated = updateWebhook(id, {
      ...(config.name !== undefined ? { name: config.name } : {}),
      ...(config.description !== undefined ? { description: config.description } : {}),
      ...(config.methods ? { methods: config.methods } : {}),
      ...(config.verifier ? { verifier: config.verifier } : {}),
      ...(config.secretNames ? { secretNames: config.secretNames } : {}),
      ...(config.targets ? { targets: config.targets } : {}),
      ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
      ...(config.cooldownSeconds !== undefined ? { cooldownSeconds: config.cooldownSeconds } : {}),
      ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
      ...(args.rotateHookId ? { rotateHookId: true } : {}),
      ...(args.path !== undefined && nextDirectory ? {
        directory: nextDirectory,
        projectId: nextProjectId ?? null,
        relativePath: nextProjectId ? nextRelative ?? null : null,
      } : {}),
    })
    if (!updated) return toolResult({ status: 'error', message: `Webhook not found: ${id}` }, true)
    applySecrets(updated.id, {
      generateSecrets,
      secrets,
      confirmSecrets: outcome.webhookSecrets,
      declared: updated.secretNames,
    })
  } catch (err) {
    return toolResult({ status: 'error', message: err instanceof Error ? err.message : String(err) }, true)
  }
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

export function registerWebhookTools(server: McpServer, deps: BuiltInSuperoneToolDeps): void {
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
        path: z.string().optional(),
        name: z.string().optional(),
        description: z.string().optional(),
        methods: z.array(z.enum(['POST', 'GET', 'PUT', 'PATCH', 'DELETE'])).optional(),
        verifier: z.object({
          preset: z.enum(WEBHOOK_VERIFIER_PRESETS as [WebhookVerifierPreset, ...WebhookVerifierPreset[]]),
          secretName: z.string().optional(),
          headerName: z.string().optional(),
          prefix: z.string().optional(),
          encoding: z.enum(['hex', 'base64']).optional(),
          toleranceSeconds: z.number().int().optional(),
        }).optional(),
        secretNames: z.array(z.string()).optional(),
        targets: z.array(z.object({
          key: z.string(),
          automationId: z.string(),
          environmentId: z.string().optional(),
          concurrency: z.enum(['skip', 'queue-latest']).optional(),
        })).optional(),
        timeoutMs: z.number().int().optional(),
        cooldownSeconds: z.number().int().optional(),
        enabled: z.boolean().optional(),
        secrets: z.record(z.string(), z.string()).optional(),
        generateSecrets: z.array(z.string()).optional(),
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
}
