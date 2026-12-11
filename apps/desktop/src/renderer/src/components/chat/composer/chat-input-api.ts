import type { ImageEditDraft, MentionKind, SessionWriteTarget } from '@/stores/chat'

/** A file staged for a remote session: its upload status key, and the session a draft became. */
export interface MentionUpload {
  path: string
  owner?: SessionWriteTarget
}

/** What a mention carries besides its value: a staged file's upload, or a session's host. */
export interface MentionExtra {
  upload?: MentionUpload
  /** A mentioned session's machine, as this desktop's connection id. */
  hostConnectionId?: string
}

/** A picture for the chat input: a file on this machine (an SVG goes as a PNG rendering), or bytes in hand. */
export type ChatInputImage = { path: string; name?: string } | { base64: string; mimeType: string; name: string; note?: string }

/** A piece of an AI image edit, in the order the chat input shows it: text, a change's chip, or a picture. */
export type ImageEditPart =
  | { text: string }
  | { changeId: string }
  | { mention: { kind: MentionKind; value: string; displayName: string; uploadPath?: string } }
  /** `original` marks the picture being edited, which keeps the request alive without any change chip. */
  | { image: ChatInputImage; original?: boolean }

/**
 * Mutable handles ChatInput installs on mount.
 * Kept in this leaf module so sidebar/markdown callers do not import ChatInput
 * (TipTap + slash popups) just to mention a file or session.
 */
export const chatInputAPI: {
  insertMention: ((kind: MentionKind, value: string, displayName: string, extra?: MentionExtra) => void) | null
  addImageFromPath: ((absPath: string) => Promise<void> | void) | null
  addImageFromBase64: ((base64: string, mimeType: string, name: string, note?: string) => Promise<void> | void) | null
  /** The names the draft's attachments hold, which a new picture's name must not repeat. */
  attachmentNames: (() => string[]) | null
  /** Stage an edit from the AI image editor: its pictures, text and change chips inline at the caret. */
  insertImageEdit: ((edit: ImageEditDraft, parts: ImageEditPart[], owner?: SessionWriteTarget) => Promise<void>) | null
} = { insertMention: null, addImageFromPath: null, addImageFromBase64: null, attachmentNames: null, insertImageEdit: null }
