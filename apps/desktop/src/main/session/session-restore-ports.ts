import type { DesktopRestorePorts } from './session-restore-facts'
import { loadRealtimeTimeline } from './realtime-timeline-repo'
import { whenHighlighterReady } from '@superone/runtime/stream/delivery/highlight'
import { loadStoredSessionState } from '../db/db-sessions'

export const desktopRestorePorts: DesktopRestorePorts = {
  prepare: async (session) => {
    await whenHighlighterReady()
    return session?.snapshot.harnessId === 'acp-grok'
      ? import('../acp/grok-sandbox').then(m => m.currentGrokSandbox()).catch(() => undefined)
      : undefined
  },
  realtime: loadRealtimeTimeline,
  stored: loadStoredSessionState,
}
