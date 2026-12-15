import type { JSONContent } from '@tiptap/react'

export interface RoomDraft {
  text: string
  docJson: JSONContent | null
}

const STORAGE_KEY = 'superone.room-drafts.v1'
const drafts = new Map<string, RoomDraft>()
let loaded = false

function ensureLoaded() {
  if (loaded) return
  loaded = true
  if (typeof localStorage === 'undefined') return
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object') return
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || typeof value !== 'object') continue
      const candidate = value as { text?: unknown; docJson?: unknown }
      if (typeof candidate.text !== 'string') continue
      drafts.set(key, {
        text: candidate.text,
        docJson: candidate.docJson && typeof candidate.docJson === 'object' ? candidate.docJson as JSONContent : null,
      })
    }
  } catch {
    // A corrupt browser value should not prevent the composer from opening.
  }
}

function persist() {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(drafts)))
  } catch {
    // Storage quota and private-mode failures are safe to ignore.
  }
}

export function getRoomDraft(key: string): RoomDraft | null {
  ensureLoaded()
  return drafts.get(key) ?? null
}

export function setRoomDraft(key: string, draft: RoomDraft) {
  ensureLoaded()
  drafts.set(key, draft)
  persist()
}

export function clearRoomDraft(key: string) {
  ensureLoaded()
  if (drafts.delete(key)) persist()
}

export function clearAllRoomDraftsForTests() {
  drafts.clear()
  loaded = false
  if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY)
}
