import { useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * A ref holding the latest committed `value`, for callbacks that run after
 * render (gesture responders, timers, async continuations) without
 * re-subscribing.
 */
export function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value)
  useLayoutEffect(() => {
    ref.current = value
  })
  return ref
}
