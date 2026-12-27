import type { AgentEvent } from '@superone/shared/agent-types'
import type { SessionManager } from '../session/types'

export function turnEnded(
  sessions: Pick<SessionManager, 'onAny'>,
  sessionId: string,
  timeoutMs: number,
): { done: Promise<'idle' | 'error' | 'timeout'>; cancel: () => void } {
  let stop = () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  const done = new Promise<'idle' | 'error' | 'timeout'>((resolve) => {
    let busy = false
    stop = sessions.onAny((id, event: AgentEvent, replay) => {
      if (replay || id !== sessionId) return
      if (event.type === 'message_error') resolve('error')
      if (event.type !== 'status_change') return
      if (event.status === 'idle' && busy) resolve('idle')
      else if (event.status !== 'idle') busy = true
    })
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
  })
  return { done: done.finally(() => { stop(); if (timer) clearTimeout(timer) }), cancel: () => { stop(); if (timer) clearTimeout(timer) } }
}
