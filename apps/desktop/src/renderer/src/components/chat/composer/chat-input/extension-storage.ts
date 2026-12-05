import type { Editor } from '@tiptap/core'

/**
 * Patches a composer extension's storage in place. Storage is tiptap's mutable side
 * channel into an extension's ProseMirror plugins, so the caller then dispatches an
 * empty transaction to redraw decorations. Returns false when the editor was built
 * without that extension.
 */
export function patchExtensionStorage<T extends object>(editor: Editor, extension: string, patch: Partial<T>): boolean {
  const storage = (editor.storage as unknown as Record<string, T | undefined>)[extension]
  if (!storage) return false
  Object.assign(storage, patch)
  return true
}
