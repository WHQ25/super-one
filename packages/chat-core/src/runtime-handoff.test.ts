import { describe, expect, it } from 'vitest'
import { createDefaultChatCoreSession } from './defaults'
import { applyEventToSession } from './reducer'

describe('runtime handoff wait', () => {
  it('opens and closes with the host announcements', () => {
    let session = createDefaultChatCoreSession()
    expect(session.runtimeHandoffWaiting).toBe(false)
    session = { ...session, ...applyEventToSession(session, { type: 'runtime_handoff', waiting: true }) }
    expect(session.runtimeHandoffWaiting).toBe(true)
    session = { ...session, ...applyEventToSession(session, { type: 'runtime_handoff', waiting: false }) }
    expect(session.runtimeHandoffWaiting).toBe(false)
  })

  it('closes when the session goes idle, in case the end was missed', () => {
    let session = { ...createDefaultChatCoreSession(), runtimeHandoffWaiting: true }
    session = { ...session, ...applyEventToSession(session, { type: 'status_change', status: 'idle' }) }
    expect(session.runtimeHandoffWaiting).toBe(false)
  })
})
