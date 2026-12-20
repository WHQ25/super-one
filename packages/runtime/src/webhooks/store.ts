import { randomUUID } from 'node:crypto'
import { basename, join, resolve } from 'node:path'
import type {
  CreateWebhookRequest,
  UpdateWebhookRequest,
  Webhook,
  WebhookMethod,
  WebhookSource,
  WebhookTarget,
} from '@superone/shared/agent-types'
import { generateWebhookHookId } from './relay-client'
import { isWebhookProjectDirectory, readWebhookDirectory, writeWebhookSource } from './source'
import { createWebhookRecordsStore } from './store-records'
import {
  ensureWebhooksTables,
  parseJsonArray,
  type DbWebhookRow,
  type WebhookSqliteDb,
} from './store-schema'
import {
  assertMethods,
  assertScript,
  assertSecretNames,
  assertTargets,
  clampCooldownSeconds,
  clampTimeoutMs,
  deployVerifier,
  invalidArg,
  isPathWithinRoot,
  normalizeMethods,
  normalizeSecretNames,
  normalizeTargets,
  normalizeVerifier,
  safeParseVerifier,
} from './store-validation'

export { ensureWebhooksTables }

export interface WebhookStoreDeps {
  resolveProjectPath: (projectId: string) => string | null
  webhooksDir: string
  restrictHostDirectory?: boolean
  isSessionActive?: (sessionId: string) => boolean
  onDeleteSecret?: (webhookId: string, name: string) => void
  onDeleteAllSecrets?: (webhookId: string) => void
}

export type WebhookStore = ReturnType<typeof createWebhookStore>

export function createWebhookStore(db: WebhookSqliteDb, deps: WebhookStoreDeps) {
  ensureWebhooksTables(db)

  const restrictHostDirectory = deps.restrictHostDirectory !== false
  const inTx = <R>(fn: () => R): R => (db.transaction ? db.transaction(fn)() : fn())
  const records = createWebhookRecordsStore(db, inTx, deps.isSessionActive)

  const locateSource = (row: DbWebhookRow) => {
    if (row.source_project_id && row.source_path) {
      const root = deps.resolveProjectPath(row.source_project_id)
      if (!root || !isWebhookProjectDirectory(root, join(root, row.source_path))) {
        return { directory: '', path: row.source_path, projectId: row.source_project_id, missingRoot: true }
      }
      return { directory: join(root, row.source_path), path: row.source_path, projectId: row.source_project_id, missingRoot: false }
    }
    return { directory: row.source_path, path: row.source_path, missingRoot: false }
  }

  const cachedConfig = (row: DbWebhookRow) => ({
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    methods: normalizeMethods(parseJsonArray<WebhookMethod>(row.methods_json, ['POST'])),
    verifier: safeParseVerifier(row.verifier_json),
    secretNames: normalizeSecretNames(parseJsonArray<string>(row.secret_names_json, [])),
    targets: normalizeTargets(parseJsonArray<WebhookTarget>(row.targets_json, [])),
    timeoutMs: clampTimeoutMs(row.timeout_ms),
    cooldownSeconds: clampCooldownSeconds(row.cooldown_seconds),
  })

  const buildWebhook = (
    row: DbWebhookRow,
    config: ReturnType<typeof cachedConfig>,
    script: string,
    source: WebhookSource,
    verifierScript?: string,
    draftScript?: string,
    draftVerifierScript?: string,
  ): Webhook => ({
    id: row.id,
    hookId: row.hook_id,
    name: config.name,
    ...(config.description ? { description: config.description } : {}),
    enabled: row.enabled === 1,
    methods: config.methods,
    script,
    verifier: config.verifier,
    ...(verifierScript !== undefined ? { verifierScript } : {}),
    ...(draftScript !== undefined ? { draftScript } : {}),
    ...(draftVerifierScript !== undefined ? { draftVerifierScript } : {}),
    secretNames: config.secretNames,
    targets: config.targets,
    timeoutMs: config.timeoutMs,
    cooldownSeconds: config.cooldownSeconds,
    source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })

  const toWebhook = (row: DbWebhookRow): Webhook => {
    const located = locateSource(row)
    const config = cachedConfig(row)
    const baseSource = {
      ...(located.projectId ? { projectId: located.projectId } : {}),
      path: located.path,
      directory: located.directory,
    }
    if (located.missingRoot || !located.directory) {
      return buildWebhook(row, config, '', {
        ...baseSource,
        handlerFile: '',
        status: 'missing',
        reason: 'Webhook directory is missing or outside its project.',
      })
    }
    const read = readWebhookDirectory(located.directory)
    if (!read.ok) {
      return buildWebhook(row, { ...config, name: config.name || 'Webhook' }, '', {
        ...baseSource,
        handlerFile: read.handlerFile ?? '',
        status: 'missing',
        reason: read.error,
      })
    }
    return buildWebhook(
      row,
      config,
      row.script,
      {
        ...baseSource,
        handlerFile: read.handlerFile,
        ...(read.verifierFile ? { verifierFile: read.verifierFile } : {}),
        status: 'ok',
      },
      row.verifier_script ?? undefined,
      read.script,
      read.verifierScript,
    )
  }

  const list = (): Webhook[] => {
    const rows = db.prepare('SELECT * FROM webhooks ORDER BY created_at DESC').all() as DbWebhookRow[]
    return rows.map(toWebhook)
  }

  const get = (id: string): Webhook | undefined => {
    const row = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as DbWebhookRow | undefined
    return row ? toWebhook(row) : undefined
  }

  const findByHookId = (hookId: string): Webhook | undefined => {
    const row = db.prepare('SELECT * FROM webhooks WHERE hook_id = ?').get(hookId) as DbWebhookRow | undefined
    return row ? toWebhook(row) : undefined
  }

  const listEnabledHookIds = (): string[] => {
    const rows = db.prepare('SELECT hook_id FROM webhooks WHERE enabled = 1').all() as Array<{ hook_id: string }>
    return rows.map((r) => r.hook_id).filter(Boolean)
  }

  const listForAutomation = (automationId: string): Webhook[] =>
    list().filter((wh) => wh.targets.some((t) => !t.environmentId && t.automationId === automationId))

  const create = (data: CreateWebhookRequest): Webhook => {
    const id = data.id?.trim() || randomUUID()
    const hookId = data.hookId?.trim() || generateWebhookHookId()
    const verifier = normalizeVerifier(data.verifier)
    const methods = data.methods ? assertMethods(data.methods) : ['POST']
    const secretNames = data.secretNames ? assertSecretNames(data.secretNames) : []
    const targets = data.targets ? assertTargets(data.targets) : []
    if (data.script !== undefined) assertScript(data.script, 'handler')

    let directory = data.directory?.trim() ?? ''
    if (data.projectId) {
      const root = deps.resolveProjectPath(data.projectId)
      const relPath = data.relativePath?.trim()
      if (!root || !relPath) throw invalidArg('Webhook directory is missing or outside its project.')
      const derived = resolve(root, relPath)
      if (directory && resolve(directory) !== derived) {
        throw invalidArg('Webhook directory does not match relativePath.')
      }
      directory = derived
      if (!isPathWithinRoot(root, directory)) {
        throw invalidArg('Webhook directory is missing or outside its project.')
      }
    } else {
      if (!directory) throw invalidArg('Webhook directory is required.')
      if (restrictHostDirectory && !isPathWithinRoot(deps.webhooksDir, directory)) {
        throw invalidArg('Host webhook directory must reside within webhooksDir.')
      }
    }

    if (data.script !== undefined) {
      writeWebhookSource(directory, data.script, true)
    }
    if (data.projectId) {
      const root = deps.resolveProjectPath(data.projectId)
      if (!root || !isWebhookProjectDirectory(root, directory)) {
        throw invalidArg('Webhook directory is missing or outside its project.')
      }
    } else if (restrictHostDirectory && !isWebhookProjectDirectory(deps.webhooksDir, directory)) {
      throw invalidArg('Host webhook directory must reside within webhooksDir.')
    }
    const read = readWebhookDirectory(directory)
    if (!read.ok) throw invalidArg(read.error)
    const now = new Date().toISOString()
    const verifierScript = deployVerifier(directory, verifier, read.verifierScript, undefined, data.verifierScript)
    const sourcePath = data.projectId && data.relativePath ? data.relativePath.trim() : directory

    db.prepare(`
      INSERT INTO webhooks (
        id, hook_id, name, description, enabled, methods_json, script, verifier_json, verifier_script,
        secret_names_json, targets_json, timeout_ms, cooldown_seconds, created_at, updated_at,
        source_project_id, source_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      hookId,
      data.name?.trim() || basename(directory) || 'New Webhook',
      data.description?.trim() || null,
      data.enabled === false ? 0 : 1,
      JSON.stringify(methods),
      read.script,
      JSON.stringify(verifier),
      verifierScript,
      JSON.stringify(secretNames),
      JSON.stringify(targets),
      clampTimeoutMs(data.timeoutMs),
      clampCooldownSeconds(data.cooldownSeconds),
      now,
      now,
      data.projectId ?? null,
      sourcePath,
    )

    return get(id)!
  }

  const scaffoldHostWebhook = (
    name: string,
    enabled = true,
    script?: string,
    extra?: Partial<CreateWebhookRequest>,
  ): Webhook => {
    if (script !== undefined) assertScript(script, 'handler')
    const id = randomUUID()
    const directory = join(deps.webhooksDir, id)
    writeWebhookSource(directory, script, false)
    return create({
      ...extra,
      id,
      directory,
      projectId: undefined,
      relativePath: undefined,
      enabled,
      name: name.trim() || 'New Webhook',
      script: undefined,
    })
  }

  const update = (id: string, data: UpdateWebhookRequest): Webhook | undefined => {
    const row = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as DbWebhookRow | undefined
    if (!row) return undefined

    let sourceProjectId = row.source_project_id
    let sourcePath = row.source_path
    if (data.directory !== undefined) {
      const nextDir = data.directory.trim()
      if (data.projectId) {
        const root = deps.resolveProjectPath(data.projectId)
        const relPath = data.relativePath?.trim()
        if (!root || !relPath) throw invalidArg('Webhook directory is missing or outside its project.')
        const derived = resolve(root, relPath)
        if (nextDir && resolve(nextDir) !== derived) {
          throw invalidArg('Webhook directory does not match relativePath.')
        }
        if (!isWebhookProjectDirectory(root, derived)) {
          throw invalidArg('Webhook directory is missing or outside its project.')
        }
        sourceProjectId = data.projectId
        sourcePath = relPath
      } else {
        if (!nextDir) throw invalidArg('Webhook directory is required.')
        if (restrictHostDirectory && !isWebhookProjectDirectory(deps.webhooksDir, nextDir)) {
          throw invalidArg('Host webhook directory must reside within webhooksDir.')
        }
        sourceProjectId = null
        sourcePath = nextDir
      }
    }
    const current = cachedConfig(row)
    const nextVerifier = data.verifier !== undefined ? normalizeVerifier(data.verifier) : current.verifier
    const nextSecretNames = data.secretNames !== undefined ? assertSecretNames(data.secretNames) : current.secretNames
    const methods = data.methods ? assertMethods(data.methods) : current.methods
    const targets = data.targets ? assertTargets(data.targets) : current.targets
    const verifierChanged = JSON.stringify(nextVerifier) !== JSON.stringify(current.verifier)
    let script = row.script
    let verifierScript = row.verifier_script

    if (data.directory || data.script !== undefined || data.verifierScript !== undefined || verifierChanged) {
      const { directory } = locateSource({ ...row, source_project_id: sourceProjectId, source_path: sourcePath })
      if (!directory) throw invalidArg('Webhook project is missing.')
      const read = readWebhookDirectory(directory)
      if (!read.ok) throw invalidArg(read.error)
      script = data.script ?? (data.directory ? read.script : row.script)
      assertScript(script, 'handler')
      if (data.directory || data.verifierScript !== undefined || verifierChanged) {
        verifierScript = deployVerifier(directory, nextVerifier, read.verifierScript, current.verifier, data.verifierScript)
      }
      if (data.script !== undefined && script !== read.script) writeWebhookSource(directory, script, true)
    }

    const now = new Date().toISOString()
    const hookId = data.rotateHookId ? generateWebhookHookId() : row.hook_id
    const enabled = data.enabled ?? row.enabled === 1

    db.prepare(`
      UPDATE webhooks SET
        hook_id = ?, name = ?, description = ?, enabled = ?, methods_json = ?,
        script = ?, verifier_json = ?, verifier_script = ?, secret_names_json = ?, targets_json = ?, timeout_ms = ?,
        cooldown_seconds = ?, updated_at = ?, source_project_id = ?, source_path = ?
      WHERE id = ?
    `).run(
      hookId,
      data.name !== undefined ? (data.name.trim() || current.name) : current.name,
      data.description !== undefined ? (data.description.trim() || null) : (current.description ?? null),
      enabled ? 1 : 0,
      JSON.stringify(methods),
      script,
      JSON.stringify(nextVerifier),
      verifierScript,
      JSON.stringify(nextSecretNames),
      JSON.stringify(targets),
      data.timeoutMs !== undefined ? clampTimeoutMs(data.timeoutMs) : current.timeoutMs,
      data.cooldownSeconds !== undefined ? clampCooldownSeconds(data.cooldownSeconds) : current.cooldownSeconds,
      now,
      sourceProjectId,
      sourcePath,
      id,
    )

    if (data.secretNames !== undefined && deps.onDeleteSecret) {
      const nextSet = new Set(nextSecretNames)
      for (const oldName of current.secretNames) {
        if (!nextSet.has(oldName)) deps.onDeleteSecret(id, oldName)
      }
    }

    return get(id)
  }

  const remove = (id: string): boolean => {
    const deleted = inTx(() => {
      const ok = db.prepare('DELETE FROM webhooks WHERE id = ?').run(id).changes > 0
      if (ok) {
        db.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ?').run(id)
        db.prepare('DELETE FROM webhook_session_bindings WHERE webhook_id = ?').run(id)
      }
      return ok
    })
    if (deleted) {
      try {
        deps.onDeleteAllSecrets?.(id)
      } catch {
        return deleted
      }
    }
    return deleted
  }

  const pruneAutomationFromTargets = (automationId: string): boolean => {
    const affected = listForAutomation(automationId)
    if (affected.length === 0) return false
    const now = new Date().toISOString()
    const stmt = db.prepare('UPDATE webhooks SET targets_json = ?, updated_at = ? WHERE id = ?')
    inTx(() => {
      for (const wh of affected) {
        const nextTargets = wh.targets.filter((target) => target.environmentId || target.automationId !== automationId)
        stmt.run(JSON.stringify(nextTargets), now, wh.id)
      }
    })
    return true
  }

  return {
    list,
    get,
    findByHookId,
    listEnabledHookIds,
    listForAutomation,
    create,
    scaffoldHostWebhook,
    update,
    delete: remove,
    pruneAutomationFromTargets,
    ...records,
  }
}
