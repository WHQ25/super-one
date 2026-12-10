import { create } from 'zustand'

/**
 * `deleting` — the remove call is in flight. `removing` — it succeeded and the
 * row is collapsing before the lists drop it. `failed` — the row shakes back.
 */
export type SessionDeletePhase = 'deleting' | 'removing' | 'failed'

/** Matches the row's `duration-200` collapse. */
export const SESSION_ROW_COLLAPSE_MS = 200
/** Matches `.animate-session-delete-shake`. */
const SESSION_ROW_SHAKE_MS = 300

interface SessionActionPendingState {
  /** Sessions whose settle or unsettle call has not finished. */
  settling: ReadonlySet<string>
  deleting: ReadonlyMap<string, SessionDeletePhase>
}

const useSessionActionPendingStore = create<SessionActionPendingState>(() => ({
  settling: new Set(),
  deleting: new Map(),
}))

function sessionActionKey(folderPath: string, sessionId: string): string {
  return `${folderPath}\0${sessionId}`
}

export function isSessionSettlePending(folderPath: string, sessionId: string): boolean {
  return useSessionActionPendingStore.getState().settling.has(sessionActionKey(folderPath, sessionId))
}

export function useSessionSettlePending(folderPath: string, sessionId: string): boolean {
  const key = sessionActionKey(folderPath, sessionId)
  return useSessionActionPendingStore((state) => state.settling.has(key))
}

/** Story and test hook. A real settle goes through {@link withSessionSettlePending}. */
export function setSessionSettlePending(folderPath: string, sessionId: string, pending: boolean): void {
  const key = sessionActionKey(folderPath, sessionId)
  useSessionActionPendingStore.setState((state) => {
    if (state.settling.has(key) === pending) return state
    const settling = new Set(state.settling)
    if (pending) settling.add(key)
    else settling.delete(key)
    return { settling }
  })
}

export function clearSessionActionPending(): void {
  const { settling, deleting } = useSessionActionPendingStore.getState()
  if (settling.size === 0 && deleting.size === 0) return
  useSessionActionPendingStore.setState({ settling: new Set(), deleting: new Map() })
}

/**
 * Remote settle waits on the node before the row can leave the list. Hold the
 * spinner across that wait. A second call for the same session does nothing
 * until the first one finishes, so a double click cannot start two RPCs.
 */
export async function withSessionSettlePending<T>(
  folderPath: string,
  sessionId: string,
  work: () => Promise<T>,
): Promise<T | undefined> {
  if (isSessionSettlePending(folderPath, sessionId)) return undefined
  setSessionSettlePending(folderPath, sessionId, true)
  try {
    return await work()
  } finally {
    setSessionSettlePending(folderPath, sessionId, false)
  }
}

export function getSessionDeletePhase(folderPath: string, sessionId: string): SessionDeletePhase | null {
  return useSessionActionPendingStore.getState().deleting.get(sessionActionKey(folderPath, sessionId)) ?? null
}

export function useSessionDeletePhase(folderPath: string, sessionId: string): SessionDeletePhase | null {
  const key = sessionActionKey(folderPath, sessionId)
  return useSessionActionPendingStore((state) => state.deleting.get(key) ?? null)
}

/** Story and test hook. A real delete goes through {@link runSessionDelete}. */
export function setSessionDeletePhase(folderPath: string, sessionId: string, phase: SessionDeletePhase | null): void {
  const key = sessionActionKey(folderPath, sessionId)
  useSessionActionPendingStore.setState((state) => {
    if ((state.deleting.get(key) ?? null) === phase) return state
    const deleting = new Map(state.deleting)
    if (phase) deleting.set(key, phase)
    else deleting.delete(key)
    return { deleting }
  })
}

/**
 * A remote delete waits on the node. The row shows the deleting glyph through
 * that wait, then collapses, and only after that do the lists drop it — a row
 * removed at once would leave no room for the collapse. A failure shakes the
 * row back to normal and rethrows for the caller to report. The CSS transition
 * starts a frame after the phase is set, so the lists drop the row just before
 * it reaches 0px and a virtual list never caches a zero height for it
 * (`ActiveSessionList` story "DeleteCollapsesInList"). A second call for
 * the same session does nothing while the first is in flight. Settle keeps its
 * own mark, so a delete confirmed during a settle still runs.
 */
export async function runSessionDelete(
  folderPath: string,
  sessionId: string,
  steps: { remove: () => Promise<void>; commit: () => void | Promise<void> },
): Promise<boolean> {
  const phase = getSessionDeletePhase(folderPath, sessionId)
  if (phase && phase !== 'failed') return false
  setSessionDeletePhase(folderPath, sessionId, 'deleting')
  try {
    await steps.remove()
  } catch (error) {
    setSessionDeletePhase(folderPath, sessionId, 'failed')
    setTimeout(() => {
      if (getSessionDeletePhase(folderPath, sessionId) === 'failed') setSessionDeletePhase(folderPath, sessionId, null)
    }, SESSION_ROW_SHAKE_MS)
    throw error
  }
  setSessionDeletePhase(folderPath, sessionId, 'removing')
  await new Promise((resolve) => setTimeout(resolve, SESSION_ROW_COLLAPSE_MS))
  try {
    await steps.commit()
  } finally {
    setSessionDeletePhase(folderPath, sessionId, null)
  }
  return true
}
