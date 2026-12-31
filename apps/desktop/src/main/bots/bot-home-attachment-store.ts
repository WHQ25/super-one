import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import type Database from 'better-sqlite3'
import type {
  BotHomeAttachmentRef,
  BotHomeErrorCode,
  BotHomeId,
  BotHomePrincipal,
  BotHomeStageAttachmentInput,
} from '@superone/shared/bot-home'

const ATTACHMENTS_DIRNAME = '.home-attachments'
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'text/csv': '.csv',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
}

export interface StagedAttachmentRecord {
  refId: string
  botId: string
  homeId: string
  environmentId: string
  principalId: string
  stagingKey?: string
  contentHash: string
  stagedPath: string
  name: string
  mimeType: string
  size: number
  kind: NonNullable<BotHomeAttachmentRef['kind']>
  status: 'ready' | 'unavailable'
  revokedAt?: string | null
  createdAt: string
}

function attError(code: BotHomeErrorCode, message: string): Error & { code: BotHomeErrorCode } {
  return Object.assign(new Error(message), { code })
}

function inferMimeType(name?: string, sourcePath?: string, explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim().toLowerCase()
  const ext = extname(name || sourcePath || '').toLowerCase()
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

function inferKind(mimeType: string, explicit?: BotHomeAttachmentRef['kind']): NonNullable<BotHomeAttachmentRef['kind']> {
  if (explicit) return explicit
  if (mimeType.startsWith('image/')) return 'image'
  if (mimeType.startsWith('audio/')) return 'audio'
  if (mimeType.startsWith('video/')) return 'video'
  if (mimeType === 'application/pdf' || mimeType.startsWith('text/') || mimeType === 'application/json') return 'document'
  return 'file'
}

function sanitizeFileName(rawName: string | undefined, mimeType: string): string {
  const base = basename(rawName?.trim() || '')
  const cleaned = Array.from(base, (c) => (c.charCodeAt(0) < 0x20 || '\\/:*?"<>|'.includes(c) ? '_' : c)).join('').trim()
  const fallbackExt = EXT_BY_MIME[mimeType] ?? ''
  if (!cleaned || cleaned === '.' || cleaned === '..') return `attachment${fallbackExt}`
  if (!extname(cleaned) && fallbackExt) return `${cleaned}${fallbackExt}`
  return cleaned.slice(0, 120)
}

export function botHomeAttachmentsRoot(botHomePath: string): string {
  return join(resolve(botHomePath), ATTACHMENTS_DIRNAME)
}

export function isPathInsideAttachmentsRoot(botHomePath: string, candidatePath: string): boolean {
  const root = botHomeAttachmentsRoot(botHomePath)
  const abs = resolve(candidatePath)
  try {
    return dirname(abs) === root && lstatSync(root).isDirectory()
  } catch {
    return false
  }
}

function mapAttachmentRow(row: Record<string, unknown>): StagedAttachmentRecord {
  return {
    refId: String(row.ref_id),
    botId: String(row.bot_id),
    homeId: String(row.home_id),
    environmentId: String(row.environment_id),
    principalId: String(row.principal_id),
    ...(row.staging_key ? { stagingKey: String(row.staging_key) } : {}),
    contentHash: String(row.content_hash),
    stagedPath: String(row.staged_path),
    name: String(row.name),
    mimeType: String(row.mime_type),
    size: Number(row.size),
    kind: String(row.kind) as NonNullable<BotHomeAttachmentRef['kind']>,
    status: row.status === 'unavailable' ? 'unavailable' : 'ready',
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    createdAt: String(row.created_at),
  }
}

export function toPublicAttachmentRef(record: StagedAttachmentRecord, clientId?: string): BotHomeAttachmentRef {
  return {
    id: clientId?.trim() || record.refId,
    refId: record.refId,
    environmentId: record.environmentId,
    botId: record.botId,
    name: record.name,
    mimeType: record.mimeType,
    size: record.size,
    contentHash: record.contentHash,
    kind: record.kind,
    status: record.revokedAt ? 'unavailable' : record.status,
  }
}

export function stageAuthoritativeBotHomeAttachment(params: {
  db: Database.Database
  botId: string
  homeId: BotHomeId
  botHomePath: string
  environmentId: string
  principal: BotHomePrincipal
  input: BotHomeStageAttachmentInput
}): BotHomeAttachmentRef {
  const { db, botId, homeId, botHomePath, environmentId, principal, input } = params
  const mimeType = inferMimeType(input.name, input.sourcePath, input.mimeType)
  const kind = inferKind(mimeType, input.kind)
  const safeName = sanitizeFileName(input.name ?? (input.sourcePath ? basename(input.sourcePath) : undefined), mimeType)
  const stagingKey = input.stagingKey?.trim() || undefined

  let bytes: Buffer
  if (typeof input.base64 === 'string' && input.base64.length > 0) {
    const clean = input.base64.includes(',') && input.base64.startsWith('data:')
      ? input.base64.slice(input.base64.indexOf(',') + 1)
      : input.base64
    bytes = Buffer.from(clean, 'base64')
    if (bytes.byteLength === 0) {
      throw attError('invalid_argument', `Attachment "${safeName}" is empty.`)
    }
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      throw attError('invalid_argument', `Attachment "${safeName}" exceeds the 25 MB limit.`)
    }
  } else if (typeof input.sourcePath === 'string' && input.sourcePath.trim()) {
    if (principal.kind !== 'desktop_window' && principal.kind !== 'host') {
      throw attError('permission_denied', 'Remote clients must upload attachment bytes rather than referencing host file paths.')
    }
    const src = input.sourcePath.trim()
    if (!isAbsolute(src) || !existsSync(src)) {
      throw attError('not_found', `Attachment file is unavailable: ${safeName}`)
    }
    const stat = statSync(src)
    if (!stat.isFile()) {
      throw attError('invalid_argument', `Attachment path is not a regular file: ${safeName}`)
    }
    if (stat.size > MAX_ATTACHMENT_BYTES) {
      throw attError('invalid_argument', `Attachment "${safeName}" exceeds the 25 MB limit.`)
    }
    bytes = readFileSync(src)
  } else {
    throw attError('invalid_argument', `Attachment "${safeName}" has neither bytes nor an accessible file path.`)
  }

  if (environmentId !== 'local' && bytes.length > 10 * 1024 * 1024) {
    throw attError('invalid_argument', 'Remote files must fit the 10 MiB workspace upload limit.')
  }
  const contentHash = createHash('sha256').update(bytes).digest('hex')

  if (stagingKey) {
    const existingRow = db.prepare(`
      SELECT * FROM bot_home_attachments
      WHERE bot_id = ? AND principal_id = ? AND staging_key = ? AND revoked_at IS NULL
    `).get(botId, principal.principalId, stagingKey) as Record<string, unknown> | undefined
    if (existingRow) {
      const existing = mapAttachmentRow(existingRow)
      if (existing.environmentId !== environmentId || existing.contentHash !== contentHash || existing.name !== safeName || existing.mimeType !== mimeType) {
        throw attError('conflict', `stagingKey ${stagingKey} already staged different attachment content.`)
      }
      if (!isPathInsideAttachmentsRoot(botHomePath, existing.stagedPath) || !existsSync(existing.stagedPath)) {
        revokeBotHomeAttachment(db, botId, existing.refId)
      } else {
        return toPublicAttachmentRef(existing, input.id)
      }
    }
  }

  const existingByContent = db.prepare(`
    SELECT * FROM bot_home_attachments
    WHERE bot_id = ? AND environment_id = ? AND content_hash = ? AND name = ? AND mime_type = ? AND revoked_at IS NULL
    ORDER BY created_at DESC LIMIT 1
  `).get(botId, environmentId, contentHash, safeName, mimeType) as Record<string, unknown> | undefined
  if (existingByContent) {
    const existing = mapAttachmentRow(existingByContent)
    if (isPathInsideAttachmentsRoot(botHomePath, existing.stagedPath) && existsSync(existing.stagedPath)) {
      return toPublicAttachmentRef(existing, input.id)
    }
  }

  const dir = botHomeAttachmentsRoot(botHomePath)
  mkdirSync(dir, { recursive: true })
  if (!lstatSync(dir).isDirectory()) throw attError('permission_denied', 'Invalid attachment storage directory.')
  const refId = `attref_${randomUUID()}`
  const stagedPath = join(dir, `${refId}-${safeName}`)
  writeFileSync(stagedPath, bytes, { flag: 'wx' })
  const now = new Date().toISOString()

  db.prepare(`
    INSERT INTO bot_home_attachments (
      ref_id, bot_id, home_id, environment_id, principal_id, staging_key, content_hash,
      staged_path, name, mime_type, size, kind, status, revoked_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', NULL, ?)
  `).run(
    refId,
    botId,
    homeId,
    environmentId,
    principal.principalId,
    stagingKey ?? null,
    contentHash,
    stagedPath,
    safeName,
    mimeType,
    bytes.byteLength,
    kind,
    now,
  )

  return toPublicAttachmentRef({
    refId,
    botId,
    homeId,
    environmentId,
    principalId: principal.principalId,
    ...(stagingKey ? { stagingKey } : {}),
    contentHash,
    stagedPath,
    name: safeName,
    mimeType,
    size: bytes.byteLength,
    kind,
    status: 'ready',
    revokedAt: null,
    createdAt: now,
  }, input.id)
}

export function validateAndResolveSendAttachments(params: {
  db: Database.Database
  botId: string
  homeId: BotHomeId
  botHomePath: string
  environmentId: string
  attachments?: BotHomeAttachmentRef[]
}): BotHomeAttachmentRef[] | undefined {
  const { db, botId, homeId, botHomePath, environmentId, attachments } = params
  if (!attachments || attachments.length === 0) return undefined
  const resolved: BotHomeAttachmentRef[] = []
  for (const raw of attachments) {
    if (!raw || typeof raw !== 'object') {
      throw attError('invalid_argument', 'Invalid attachment entry.')
    }
    if (typeof raw.path === 'string' && raw.path.trim() && !raw.refId) {
      throw attError('permission_denied', 'Raw attachment paths are not accepted; stage attachments first.')
    }
    const refId = typeof raw.refId === 'string' ? raw.refId.trim() : ''
    if (!refId) {
      throw attError('invalid_argument', 'Attachment refId is required.')
    }
    const row = db.prepare('SELECT * FROM bot_home_attachments WHERE ref_id = ?')
      .get(refId) as Record<string, unknown> | undefined
    if (!row) {
      throw attError('foreign_reference', `Unknown attachment reference: ${refId}.`)
    }
    const record = mapAttachmentRow(row)
    if (record.botId !== botId || record.homeId !== homeId) {
      throw attError('foreign_reference', `Attachment ${refId} does not belong to Bot ${botId}.`)
    }
    if (record.environmentId !== environmentId) {
      throw attError('foreign_reference', `Attachment ${refId} belongs to environment ${record.environmentId}, not ${environmentId}.`)
    }
    if (record.revokedAt || record.status !== 'ready') {
      throw attError('permission_denied', `Attachment ${refId} is revoked or unavailable.`)
    }
    if (!isPathInsideAttachmentsRoot(botHomePath, record.stagedPath) || !existsSync(record.stagedPath)) {
      throw attError('not_found', `Staged attachment ${refId} is no longer available on disk.`)
    }
    const lstat = lstatSync(record.stagedPath)
    if (!lstat.isFile() || lstat.size !== record.size) {
      throw attError('permission_denied', `Staged attachment ${refId} failed integrity verification.`)
    }
    resolved.push(toPublicAttachmentRef(record, raw.id))
  }
  return resolved
}

export function lookupAuthoritativeAttachment(params: {
  db: Database.Database
  refId: string
  botId: string
  botHomePath: string
  targetEnvironmentId: string
}): { ok: true; record: StagedAttachmentRecord } | { ok: false; reason: string } {
  const { db, refId, botId, botHomePath, targetEnvironmentId } = params
  const row = db.prepare('SELECT * FROM bot_home_attachments WHERE ref_id = ?')
    .get(refId) as Record<string, unknown> | undefined
  if (!row) return { ok: false, reason: `Attachment reference ${refId} not found.` }
  const record = mapAttachmentRow(row)
  if (record.botId !== botId) return { ok: false, reason: `Attachment ${refId} does not belong to this Bot.` }
  if (record.environmentId !== targetEnvironmentId) {
    return { ok: false, reason: `Attachment ${refId} is bound to environment ${record.environmentId}, not ${targetEnvironmentId}.` }
  }
  if (record.revokedAt || record.status !== 'ready') {
    return { ok: false, reason: `Attachment ${refId} access was revoked.` }
  }
  if (!isPathInsideAttachmentsRoot(botHomePath, record.stagedPath) || !existsSync(record.stagedPath)) {
    return { ok: false, reason: `Attachment "${record.name}" is unavailable on disk.` }
  }
  try {
    const lstat = lstatSync(record.stagedPath)
    if (!lstat.isFile() || lstat.size !== record.size) {
      return { ok: false, reason: `Attachment "${record.name}" failed path validation.` }
    }
  } catch {
    return { ok: false, reason: `Attachment "${record.name}" is unavailable.` }
  }
  return { ok: true, record }
}

export function revokeBotHomeAttachment(db: Database.Database, botId: string, refId: string): boolean {
  const res = db.prepare(`
    UPDATE bot_home_attachments
    SET revoked_at = ?, status = 'unavailable'
    WHERE ref_id = ? AND bot_id = ? AND revoked_at IS NULL
  `).run(new Date().toISOString(), refId, botId)
  return res.changes === 1
}
