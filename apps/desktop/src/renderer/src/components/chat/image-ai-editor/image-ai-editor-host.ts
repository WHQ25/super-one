import { useEffect, useRef } from 'react'

/** A picture the user asked to edit with AI. */
export interface ImageAIEditorRequest {
  /** Path on this machine. */
  path: string
  /** File name shown to the model; defaults to the path's last segment. */
  name?: string
}

type Listener = () => void

let request: ImageAIEditorRequest | null = null
const listeners = new Set<Listener>()

function emit(): void {
  for (const listener of listeners) listener()
}

/**
 * Open the AI editor on a picture. Kept in this leaf module so any image
 * surface can offer it without importing the editor itself.
 */
export function openImageAIEditor(next: ImageAIEditorRequest): void {
  request = next
  emit()
}

export function closeImageAIEditor(): void {
  if (!request) return
  request = null
  emit()
}

export function getImageAIEditorRequest(): ImageAIEditorRequest | null {
  return request
}

export function subscribeImageAIEditor(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * A full-window viewer makes way for the editor opened from it, so it does not
 * also act on the editor's keys or sit over the chat once the edit is handed over.
 */
export function useYieldToImageAIEditor(open: boolean, close: () => void): void {
  const closeRef = useRef(close)
  useEffect(() => { closeRef.current = close })
  useEffect(() => {
    if (!open) return
    return subscribeImageAIEditor(() => { if (request) closeRef.current() })
  }, [open])
}
