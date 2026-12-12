const editListeners = new Set<(id: string) => void>()

/** Open a saved comment's note in the transcript showing it (composer chip → note). */
export function requestReplyCommentEdit(id: string): void {
  for (const listener of editListeners) listener(id)
}

export function onReplyCommentEditRequest(listener: (id: string) => void): () => void {
  editListeners.add(listener)
  return () => { editListeners.delete(listener) }
}
