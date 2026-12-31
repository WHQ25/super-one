import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, posix } from 'node:path'
import type Database from 'better-sqlite3'
import type { ImageAttachment } from '@superone/shared/agent-types'
import type { BotHomeAttachmentRef } from '@superone/shared/bot-home'
import {
  botHomeAttachmentsRoot,
  lookupAuthoritativeAttachment,
} from './bot-home-attachment-store'

const MAX_TEXT_INLINE_BYTES = 64 * 1024

export const botHomeAttachmentsDir = botHomeAttachmentsRoot

export type ResolvedBotHomeAttachment =
  | {
      ok: true
      ref: BotHomeAttachmentRef
      path: string
      name: string
      mimeType: string
      size: number
      kind: NonNullable<BotHomeAttachmentRef['kind']>
    }
  | {
      ok: false
      ref: BotHomeAttachmentRef
      name: string
      reason: string
    }

export function resolveBotHomeAttachment(input: {
  db: Database.Database
  botId: string
  botHomePath: string
  targetEnvironmentId: string
  attachment: BotHomeAttachmentRef
}): ResolvedBotHomeAttachment {
  const { db, botId, botHomePath, targetEnvironmentId, attachment } = input
  const fallbackName = attachment.name || attachment.refId || attachment.id || 'attachment'
  const refId = typeof attachment.refId === 'string' ? attachment.refId.trim() : ''
  if (!refId) {
    return {
      ok: false,
      ref: attachment,
      name: fallbackName,
      reason: 'Attachment is missing an authoritative refId.',
    }
  }
  const lookedUp = lookupAuthoritativeAttachment({
    db,
    refId,
    botId,
    botHomePath,
    targetEnvironmentId,
  })
  if (!lookedUp.ok) {
    return { ok: false, ref: attachment, name: fallbackName, reason: lookedUp.reason }
  }
  const { record } = lookedUp
  return {
    ok: true,
    ref: {
      id: attachment.id ?? record.refId,
      refId: record.refId,
      environmentId: record.environmentId,
      botId: record.botId,
      name: record.name,
      mimeType: record.mimeType,
      size: record.size,
      contentHash: record.contentHash,
      kind: record.kind,
      status: record.status,
    },
    path: record.stagedPath,
    name: record.name,
    mimeType: record.mimeType,
    size: record.size,
    kind: record.kind,
  }
}

export function readHomeAttachmentBytes(source: Extract<ResolvedBotHomeAttachment, { ok: true }>): Buffer {
  const bytes = readFileSync(source.path)
  if (bytes.length !== source.size || createHash('sha256').update(bytes).digest('hex') !== source.ref.contentHash) {
    throw new Error('Attachment changed after staging.')
  }
  return bytes
}

export interface PreparedBotHomeTurnInputs {
  content: string
  images?: ImageAttachment[]
  unavailableAttachments: Array<{ name: string; reason: string }>
  deliveredAttachments: Array<{ name: string; path: string; mimeType: string; size: number; kind: string }>
}

function isReadableTextMime(mimeType: string): boolean {
  return mimeType.startsWith('text/') || mimeType === 'application/json' || mimeType === 'application/xml'
}

export function prepareBotHomeAttachmentsForTurn(input: {
  db: Database.Database
  botId: string
  botHomePath: string
  targetEnvironmentId: string
  text: string
  attachments?: BotHomeAttachmentRef[]
  supportsImageInput?: boolean
  stageFile?: (relativePath: string, bytes: Buffer) => string
}): PreparedBotHomeTurnInputs {
  if (!input.attachments?.length) {
    return {
      content: input.text,
      unavailableAttachments: [],
      deliveredAttachments: [],
    }
  }

  const images: ImageAttachment[] = []
  const fileNotes: string[] = []
  const unavailableAttachments: Array<{ name: string; reason: string }> = []
  const deliveredAttachments: Array<{ name: string; path: string; mimeType: string; size: number; kind: string }> = []

  for (const att of input.attachments) {
    const resolved = resolveBotHomeAttachment({
      db: input.db,
      botId: input.botId,
      botHomePath: input.botHomePath,
      targetEnvironmentId: input.targetEnvironmentId,
      attachment: att,
    })
    if (!resolved.ok) {
      unavailableAttachments.push({ name: resolved.name, reason: resolved.reason })
      fileNotes.push(`[Attachment unavailable: ${resolved.name} — ${resolved.reason}]`)
      continue
    }

    const { name, mimeType, size, kind } = resolved
    try {
      const bytes = readHomeAttachmentBytes(resolved)
      // Match the node session.send envelope. Overflow still travels as a readable file.
      const canInline = input.targetEnvironmentId === 'local' || (images.length < 8 && Math.ceil(size / 3) * 4 <= 5_500_000)
      if (kind === 'image' && input.supportsImageInput !== false && canInline) {
        images.push({
          id: att.id ?? resolved.ref.refId ?? randomUUID(),
          name,
          mimeType,
          base64: bytes.toString('base64'),
          ...(input.targetEnvironmentId === 'local' ? { originalPath: resolved.path } : {}),
        })
        deliveredAttachments.push({ name, path: resolved.path, mimeType, size, kind })
        continue
      }
      const path = input.targetEnvironmentId === 'local'
        ? resolved.path
        : input.stageFile?.(`.home-attachments/${basename(resolved.path)}`, bytes)
      if (!path) throw new Error('The destination does not support file transfer.')
      deliveredAttachments.push({ name, path, mimeType, size, kind })
      const excerpt = isReadableTextMime(mimeType) && size <= MAX_TEXT_INLINE_BYTES
        ? '\n```\n' + bytes.toString('utf8').slice(0, 4000) + '\n```' : ''
      const label = kind === 'image' ? 'Image attachment (model image input unsupported; authorized readable file)' : 'Authorized attachment file'
      fileNotes.push(`[${label}: ${name} (${mimeType}, ${size} bytes) at ${path}]${excerpt}`)
    } catch {
      const reason = 'Attachment could not be verified or delivered.'
      unavailableAttachments.push({ name, reason })
      fileNotes.push(`[Attachment unavailable: ${name} — ${reason}]`)
    }
  }

  const merged = [input.text.trim(), ...fileNotes].filter(Boolean).join('\n\n')
  return {
    content: merged || (images.length > 0 ? '[Image attachment]' : input.text),
    ...(images.length > 0 ? { images } : {}),
    unavailableAttachments,
    deliveredAttachments,
  }
}

/** Resolve on the desktop and copy only files the node must open, using its own project root. */
export async function prepareNodeHomeAttachments(
  input: Parameters<typeof prepareBotHomeAttachmentsForTurn>[0],
  node: Awaited<ReturnType<typeof import('./bot-node').resolveBotNode>>,
  signal: AbortSignal,
): Promise<PreparedBotHomeTurnInputs> {
  if (node.environmentId !== input.targetEnvironmentId) throw new Error('Attachment destination changed.')
  const files = new Map<string, Buffer>()
  const prepared = prepareBotHomeAttachmentsForTurn({
    ...input,
    stageFile(relativePath, bytes) {
      files.set(relativePath, bytes)
      return posix.join(node.home.path, relativePath)
    },
  })
  if (prepared.unavailableAttachments.length) throw new Error(prepared.unavailableAttachments[0]!.reason)
  for (const [relativePath, content] of files) {
    signal.throwIfAborted()
    await node.p.writeFile(node.env.connectionId, {
      environmentId: node.environmentId, projectId: node.home.projectId, relativePath, content,
    })
  }
  return prepared
}

export function sanitizeAttachmentMetadataForDecision(
  attachments: BotHomeAttachmentRef[] | undefined,
): Array<{ id?: string; refId?: string; name?: string; mimeType?: string; size?: number; kind?: string; status?: string }> | undefined {
  if (!attachments?.length) return undefined
  return attachments.map((att) => ({
    ...(att.id ? { id: att.id } : {}),
    ...(att.refId ? { refId: att.refId } : {}),
    ...(att.name ? { name: att.name } : {}),
    ...(att.mimeType ? { mimeType: att.mimeType } : {}),
    ...(att.size !== undefined ? { size: att.size } : {}),
    ...(att.kind ? { kind: att.kind } : {}),
    ...(att.status ? { status: att.status } : {}),
  }))
}
