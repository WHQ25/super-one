import { useEffect, useState } from 'react'
import { useDetailScope } from './detail-scope'

/** The joined detail text of `references` once `expanded`, through the surrounding detail scope. */
export function useDeferredText(references: string[] | undefined, expanded: boolean, complete = false) {
  const scope = useDetailScope()
  const client = scope?.client
  const environmentId = scope?.environmentId
  const sessionId = scope?.sessionId
  const [attempt, setAttempt] = useState(0)
  // References are compared by value: callers pass a fresh array each render.
  const key = JSON.stringify(references ?? [])
  // Each new request starts loading and clears the previous error.
  const request = expanded && references?.length && scope
    ? JSON.stringify([key, complete, attempt, environmentId, sessionId])
    : null
  const [seen, setSeen] = useState({ request, client })
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(request !== null)
  if (seen.request !== request || seen.client !== client) {
    setSeen({ request, client })
    if (request) {
      setLoading(true)
      setError('')
    }
  }
  useEffect(() => {
    if (!expanded || !client || environmentId === undefined || sessionId === undefined) return
    const detailRefs = JSON.parse(key) as string[]
    if (!detailRefs.length) return
    return client.open(
      detailRefs.map((detailRef) => ({ environmentId, sessionId, detailRef })),
      { complete, onText: setText, onError: setError, onSettled: () => setLoading(false) },
    )
  }, [expanded, key, complete, attempt, client, environmentId, sessionId])
  return { text, error, loading, retry: () => setAttempt(value => value + 1) }
}
