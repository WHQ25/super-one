import type { ImageEditDraft, MentionKind, SessionWriteTarget } from '@/stores/chat'

/** A file staged for a remote session: its upload status key, and the session a draft became. */
export interface MentionUpload {
  path: string
  owner?: SessionWriteTarget
}

/**
 * Mutable handles ChatInput installs on mount.
 * Kept in this leaf module so sidebar/markdown callers do not import ChatInput
 * (TipTap + slash popups) just to mention a file or session.
 */
export const chatInputAPI: {
  insertMention: ((kind: MentionKind, value: string, displayName: string, upload?: MentionUpload) => void) | null
  addImageFromPath: ((absPath: string) => Promise<void> | void) | null
  addImageFromBase64: ((base64: string, mimeType: string, name: string, note?: string) => Promise<void> | void) | null
  /** Stage an edit from the AI image editor: one removable chip per change. */
  addImageEdit: ((edit: ImageEditDraft) => void) | null
} = { insertMention: null, addImageFromPath: null, addImageFromBase64: null, addImageEdit: null }
