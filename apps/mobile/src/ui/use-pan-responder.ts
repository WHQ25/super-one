import { useState } from 'react'
import { PanResponder, type PanResponderCallbacks, type PanResponderInstance } from 'react-native'
import { useLatestRef } from '../use-latest-ref'

/**
 * One `PanResponder` for the component's lifetime whose handlers are the latest
 * rendered ones, so a gesture keeps its state across re-renders. The set of
 * handlers is fixed by the first render.
 */
export function usePanResponder(config: PanResponderCallbacks): PanResponderInstance {
  const latest = useLatestRef(config)
  const [responder] = useState(() => {
    const forwarded: Record<string, unknown> = {}
    for (const key of Object.keys(config) as Array<keyof PanResponderCallbacks>) {
      forwarded[key] = (...args: unknown[]) => (latest.current[key] as (...args: unknown[]) => unknown)(...args)
    }
    return PanResponder.create(forwarded as PanResponderCallbacks)
  })
  return responder
}
