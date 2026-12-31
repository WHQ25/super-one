import type Database from 'better-sqlite3'
import type { BotHomeAttachmentRef, BotHomeEntry } from '@superone/shared/bot-home'
import type { BotHomeHostContext } from './bot-home-store'
import { readHomeAttachmentBytes, resolveBotHomeAttachment } from './bot-home-attachments'
import { previewAttachment } from '../remote/attachment-thumbnail'

// Cache only small thumbnails. Recheck the backing grant and file on every
// delivery, including when the client is replaying an old change.
const previews = new Map<string, string | null>()

export function addHomePreviews(db: Database.Database, bot: BotHomeHostContext, entry: BotHomeEntry): BotHomeEntry {
  if (entry.authorKind !== 'user' || !entry.attachments?.length) return entry
  const attachments = entry.attachments.map((attachment): BotHomeAttachmentRef => {
    if (!attachment.refId) return attachment
    const source = resolveBotHomeAttachment({
      db, botId: bot.botId, botHomePath: bot.projectPath, targetEnvironmentId: bot.environmentId, attachment,
    })
    if (!source.ok) return { ...attachment, status: 'unavailable', unavailableReason: source.reason }
    if (source.kind !== 'image') return source.ref
    const key = attachment.refId
    let previewUrl = previews.get(key)
    if (previewUrl === undefined) {
      try {
        const thumb = previewAttachment({
          id: key, name: source.name, mimeType: source.mimeType, base64: readHomeAttachmentBytes(source).toString('base64'),
        })
        previewUrl = thumb.base64 ? `data:${thumb.mimeType};base64,${thumb.base64}` : null
      } catch {
        // Unsupported codecs still have a chip that can load the original.
        previewUrl = null
      }
      if (previews.size >= 128) previews.delete(previews.keys().next().value!)
      previews.set(key, previewUrl)
    }
    return previewUrl ? { ...source.ref, previewUrl } : source.ref
  })
  return { ...entry, attachments }
}
