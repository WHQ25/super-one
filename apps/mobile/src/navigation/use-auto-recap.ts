import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import type { RelayClient } from '@superone/relay-client'
import { createMobileAutoRecap, requestAutoSessionRecap } from '../auto-recap'
import { runtimeSessionRef } from '../runtime-session-rpc'
import { useLatestRef } from '../use-latest-ref'

/** Grok auto recap: session switch and app background/inactive both count as away.
 * Recap is requested on return, not while the chat is still in the background. */
export function useAutoRecap({ clientRef, sessionId, projectPath, sourceEnvironmentId, eligible }: {
  clientRef: { current: RelayClient | null }
  sessionId: string | null
  projectPath: string | null
  sourceEnvironmentId: string | null
  eligible: boolean
}): { markRecapShown: (sessionId: string) => void } {
  const recapRef = useRef<ReturnType<typeof createMobileAutoRecap> | null>(null)
  const source = useLatestRef(sourceEnvironmentId)
  const [appActive, setAppActive] = useState(() => AppState.currentState === 'active')

  useEffect(() => {
    const recap = createMobileAutoRecap({
      requestAutoRecap: async (recapSessionId) => {
        const client = clientRef.current
        if (!client) return false
        return requestAutoSessionRecap(client, runtimeSessionRef(client, recapSessionId, source.current))
      },
    })
    recapRef.current = recap
    return () => {
      recap.dispose()
      recapRef.current = null
    }
  }, [clientRef, source])

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      setAppActive(next === 'active')
    })
    return () => subscription.remove()
  }, [])

  useEffect(() => {
    recapRef.current?.sync(
      sessionId && projectPath
        ? { sessionId, projectPath }
        : null,
      appActive,
      eligible,
    )
  }, [sessionId, projectPath, eligible, appActive])

  const markRecapShown = useCallback((shownSessionId: string) => {
    recapRef.current?.markRecapShown(shownSessionId)
  }, [])

  return { markRecapShown }
}
