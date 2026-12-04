import { useCallback, useLayoutEffect, useRef, useState } from 'react'

/**
 * Which of a decision's actions is in flight. `run` drops clicks while one is
 * pending. A rejection or a `false` result returns to idle and reports through
 * `onError`; success stays pending because answering clears the decision.
 * A new `owner` (the next request in the same card) starts idle.
 */
export function usePendingAction<K extends string = string>(owner: unknown, onError?: (cause: unknown) => void) {
  const [state, setState] = useState<{ owner: unknown; action: K } | null>(null)
  const ownerRef = useRef(owner)
  const busyRef = useRef<{ owner: unknown; action: K } | null>(null)
  const onErrorRef = useRef(onError)
  useLayoutEffect(() => {
    ownerRef.current = owner
    onErrorRef.current = onError
  })
  const run = useCallback(async (action: K, respond: () => unknown) => {
    const current = ownerRef.current
    if (busyRef.current && Object.is(busyRef.current.owner, current)) return
    const entry = { owner: current, action }
    busyRef.current = entry
    setState(entry)
    let failure: unknown
    try {
      if (await respond() !== false) return
    } catch (cause) {
      failure = cause
    }
    if (busyRef.current !== entry) return
    busyRef.current = null
    setState((value) => value === entry ? null : value)
    onErrorRef.current?.(failure)
  }, [])
  const pending = state && Object.is(state.owner, owner) ? state.action : null
  return { pending, run }
}
