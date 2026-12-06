import { useState } from 'react'
import { useDepsChanged } from '../use-deps-changed'
import { createSuggestedTaskActions, type SuggestedTaskLaunchRequest } from '../suggested-task-actions'

/** A native config surface captures its source session while the user edits. */
export function useSuggestedTaskLaunch(context: Parameters<typeof createSuggestedTaskActions>[0], ownerKey: string) {
  const [request, setRequest] = useState<SuggestedTaskLaunchRequest | null>(null)
  // A new owner drops the sheet the previous one opened.
  const ownerChanged = useDepsChanged([ownerKey])
  if (ownerChanged) setRequest(null)
  return {
    actions: createSuggestedTaskActions(context, setRequest),
    sheet: request ? { request, onDismiss: () => setRequest(current => current === request ? null : current) } : null,
  }
}
