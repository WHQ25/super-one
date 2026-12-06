import { useEffect, useEffectEvent } from 'react'
import { AppState } from 'react-native'

/** Immediately replace or recover the socket whenever the app resumes. */
export function useReconnectOnForeground(reconnect: () => void): void {
  const resume = useEffectEvent(reconnect)

  useEffect(() => {
    let previous = AppState.currentState
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active' && previous !== 'active') resume()
      previous = next
    })
    return () => subscription.remove()
  }, [])
}
