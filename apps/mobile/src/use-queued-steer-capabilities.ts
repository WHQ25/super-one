import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { HarnessId } from '@superone/shared/agent-types'
import type { HarnessRuntimeCapabilities } from '@superone/shared/harness/session-catalog'
import { canSteerQueued } from './queued-send'
import { useLatestRef } from './use-latest-ref'

export function useQueuedSteerCapabilities(harness: HarnessId, scopeKey?: string) {
  const [facts, setFacts] = useState<{ scopeKey?: string; runtime?: HarnessRuntimeCapabilities }>()
  const runtime = facts?.scopeKey === scopeKey ? facts?.runtime : undefined
  const owner = useLatestRef({ harness, scopeKey })
  const canSteer = canSteerQueued(harness, runtime)
  // Sends read this between renders; `sync` moves it ahead of the next one.
  const ref = useRef(canSteer)
  useLayoutEffect(() => { ref.current = canSteer })
  const sync = useCallback((next: HarnessRuntimeCapabilities | undefined) => {
    ref.current = canSteerQueued(owner.current.harness, next)
    const scope = owner.current.scopeKey
    setFacts((previous) => previous?.scopeKey === scope && previous?.runtime?.harnessId === next?.harnessId
      && previous?.runtime?.supportsQueuedSteer === next?.supportsQueuedSteer
      && previous?.runtime?.supportsStreamingToolInput === next?.supportsStreamingToolInput ? previous : { scopeKey: scope, runtime: next })
  }, [owner])
  return { canSteer, ref, sync }
}
