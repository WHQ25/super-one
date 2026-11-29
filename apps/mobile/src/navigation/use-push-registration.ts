import { useEffect, useRef } from 'react'
import type { RelayClient } from '@superone/relay-client'
import { recordDiagnostic } from '../diagnostic-log'
import { registerForPushes, type PushOpen } from '../push/push-registration'
import { expoPushPort, onPushOpened } from '../push/expo-push-port'

/**
 * Register for pushes with each desktop once connected, tagged with the saved
 * pairing so a tapped push knows which desktop to open; and report taps,
 * including the one that launched the app.
 */
export function usePushRegistration(client: RelayClient | null, connected: boolean, route: string | null, onOpen: (open: PushOpen) => void): void {
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen
  useEffect(() => {
    if (!client || !connected) return
    let alive = true
    void registerForPushes(client, expoPushPort, route)
      .then((result) => { if (alive) recordDiagnostic('push.register', { result }) })
      .catch(() => { if (alive) recordDiagnostic('push.register', { result: 'failed' }) })
    return () => { alive = false }
  }, [client, connected, route])
  useEffect(() => onPushOpened((open) => onOpenRef.current(open)), [])
}
