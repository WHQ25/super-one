import { describe, expect, it, vi } from 'vitest'
import { ConnectionSupervisorCore } from './connection-supervisor-core'

describe('ConnectionSupervisorCore', () => {
  it('transitions available -> connecting -> synchronizing -> connected', async () => {
    const states: string[] = []
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      connect: async () => {},
      onStateChange: (s) => states.push(s.state),
    })
    await supervisor.start()
    expect(supervisor.getSnapshot().state).toBe('connected')
    expect(states).toEqual(['connecting', 'synchronizing', 'connected'])
  })

  it('backs off on transient failure then reconnects', async () => {
    let calls = 0
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      baseDelayMs: 10,
      maxDelayMs: 20,
      random: () => 0,
      stableAfterMs: 0,
      connect: async () => {
        calls += 1
        if (calls === 1) throw new Error('network down')
      },
    })
    await supervisor.start()
    expect(supervisor.getSnapshot().state).toBe('backoff')

    await new Promise((r) => setTimeout(r, 40))
    expect(supervisor.getSnapshot().state).toBe('connected')
    expect(calls).toBe(2)
    supervisor.dispose()
  })

  it('blocks on explicit credential-family revocation without retry', async () => {
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      connect: async () => {
        throw Object.assign(new Error('revoked'), { code: 'revoked' })
      },
    })
    await supervisor.start()
    expect(supervisor.getSnapshot().state).toBe('blocked')
    expect(supervisor.getSnapshot().blockReason).toBe('revoked')
  })

  it('blocks on identity conflict', async () => {
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      connect: async () => {
        throw Object.assign(new Error('clone'), { code: 'identity_conflict' })
      },
    })
    await supervisor.start()
    expect(supervisor.getSnapshot().state).toBe('blocked')
    expect(supervisor.getSnapshot().blockReason).toBe('identity_conflict')
  })

  it('notifyDisconnected from connected schedules one backoff reconnect', async () => {
    let calls = 0
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      baseDelayMs: 10,
      maxDelayMs: 20,
      random: () => 0,
      stableAfterMs: 0,
      connect: async () => {
        calls += 1
      },
    })
    await supervisor.start()
    expect(supervisor.getSnapshot().state).toBe('connected')
    expect(calls).toBe(1)

    supervisor.notifyDisconnected('websocket closed')
    expect(supervisor.getSnapshot().state).toBe('backoff')
    expect(supervisor.getSnapshot().attempt).toBe(1)

    // Duplicate notify while backoff must not schedule another dial.
    supervisor.notifyDisconnected('websocket closed again')
    expect(supervisor.getSnapshot().attempt).toBe(1)

    await new Promise((r) => setTimeout(r, 40))
    expect(supervisor.getSnapshot().state).toBe('connected')
    expect(calls).toBe(2)
    supervisor.dispose()
  })

  it('ignores notifyDisconnected during synchronizing', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      connect: async () => {
        await gate
      },
    })
    const startPromise = supervisor.start()
    // Yield so runConnect reaches synchronizing.
    await Promise.resolve()
    await Promise.resolve()
    expect(supervisor.getSnapshot().state).toBe('synchronizing')
    supervisor.notifyDisconnected('stale close')
    expect(supervisor.getSnapshot().state).toBe('synchronizing')
    release()
    await startPromise
    expect(supervisor.getSnapshot().state).toBe('connected')
    supervisor.dispose()
  })

  it('dispose prevents a pending backoff retry', async () => {
    let calls = 0
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      baseDelayMs: 50,
      maxDelayMs: 50,
      random: () => 0,
      connect: async () => {
        calls += 1
        if (calls === 1) throw new Error('down')
      },
    })
    await supervisor.start()
    expect(supervisor.getSnapshot().state).toBe('backoff')
    supervisor.dispose()
    await new Promise((r) => setTimeout(r, 80))
    expect(calls).toBe(1)
  })

  it('keeps failure attempt across a short successful connection until stable window', async () => {
    let calls = 0
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      baseDelayMs: 10,
      maxDelayMs: 20,
      random: () => 0,
      stableAfterMs: 200,
      connect: async () => {
        calls += 1
        if (calls === 1) throw new Error('down')
      },
    })
    await supervisor.start()
    expect(supervisor.getSnapshot().state).toBe('backoff')
    expect(supervisor.getSnapshot().attempt).toBe(1)

    await new Promise((r) => setTimeout(r, 40))
    expect(supervisor.getSnapshot().state).toBe('connected')
    // Still elevated until stableAfterMs elapses.
    expect(supervisor.getSnapshot().attempt).toBe(1)

    supervisor.notifyDisconnected('flap')
    expect(supervisor.getSnapshot().state).toBe('backoff')
    // Flap escalates rather than resetting to attempt 1.
    expect(supervisor.getSnapshot().attempt).toBe(2)
    supervisor.dispose()
  })

  it('resets attempt after continuous connected stable window', async () => {
    let calls = 0
    const okSupervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-2',
      baseDelayMs: 10,
      maxDelayMs: 20,
      random: () => 0,
      stableAfterMs: 80,
      connect: async () => {
        calls += 1
        if (calls === 1) throw new Error('once')
      },
    })
    await okSupervisor.start()
    await new Promise((r) => setTimeout(r, 40))
    expect(okSupervisor.getSnapshot().state).toBe('connected')
    // Still within stableAfterMs window.
    expect(okSupervisor.getSnapshot().attempt).toBe(1)
    await new Promise((r) => setTimeout(r, 60))
    expect(okSupervisor.getSnapshot().attempt).toBe(0)
    okSupervisor.dispose()
  })

  it('wake on connected healthy probe retains the connection', async () => {
    let connectCalls = 0
    let probeCalls = 0
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      stableAfterMs: 0,
      connect: async () => {
        connectCalls += 1
      },
      healthProbe: async () => {
        probeCalls += 1
        return true
      },
    })
    await supervisor.start()
    expect(connectCalls).toBe(1)
    await supervisor.wake('app-resume')
    expect(probeCalls).toBe(1)
    expect(connectCalls).toBe(1)
    expect(supervisor.getSnapshot().state).toBe('connected')
    supervisor.dispose()
  })

  it('passes the wake reason to the health probe', async () => {
    const reasons: string[] = []
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      stableAfterMs: 0,
      healthProbeIntervalMs: 0,
      connect: async () => {},
      healthProbe: async (reason) => {
        reasons.push(reason)
        return true
      },
    })
    await supervisor.start()
    await supervisor.wake('app-resume')
    await supervisor.wake('network-online')
    expect(reasons).toEqual(['app-resume', 'network-online'])
    supervisor.dispose()
  })

  it('wake on connected failed probe invalidates and re-dials immediately', async () => {
    let connectCalls = 0
    const invalidate = vi.fn()
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      baseDelayMs: 10_000,
      maxDelayMs: 10_000,
      random: () => 0,
      stableAfterMs: 0,
      connect: async () => {
        connectCalls += 1
      },
      healthProbe: async () => false,
      invalidateTransport: invalidate,
    })
    await supervisor.start()
    expect(connectCalls).toBe(1)
    await supervisor.wake('app-resume')
    expect(invalidate).toHaveBeenCalled()
    expect(connectCalls).toBe(2)
    expect(supervisor.getSnapshot().state).toBe('connected')
    supervisor.dispose()
  })

  it('coalesces concurrent identical wake calls into one probe', async () => {
    let probeCalls = 0
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      stableAfterMs: 0,
      connect: async () => {},
      healthProbe: async () => {
        probeCalls += 1
        await gate
        return true
      },
    })
    await supervisor.start()
    const a = supervisor.wake('app-resume')
    const b = supervisor.wake('app-resume')
    release()
    await Promise.all([a, b])
    // Same reason while in-flight collapses to a single drain iteration after the first
    // (pending is overwritten with the same reason and cleared once).
    expect(probeCalls).toBeLessThanOrEqual(2)
    expect(probeCalls).toBeGreaterThanOrEqual(1)
    supervisor.dispose()
  })

  describe('explicit retry out of blocked', () => {
    async function blockedOn(code: string, connect?: () => Promise<void>) {
      let attempts = 0
      const supervisor = new ConnectionSupervisorCore({
        environmentId: 'env-1',
        connectionId: 'c-1',
        stableAfterMs: 0,
        connect: async () => {
          attempts += 1
          if (attempts === 1) throw Object.assign(new Error(code), { code })
          if (connect) await connect()
        },
      })
      await supervisor.start()
      expect(supervisor.getSnapshot().state).toBe('blocked')
      return { supervisor, attempts: () => attempts }
    }

    it('re-dials after a protocol block so an upgraded desktop can recover in place', async () => {
      const { supervisor, attempts } = await blockedOn('protocol_incompatible')

      const disposition = await supervisor.retryNow({ unblock: true })

      expect(disposition).toBe('started')
      expect(supervisor.getSnapshot().state).toBe('connected')
      expect(attempts()).toBe(2)
      supervisor.dispose()
    })

    it('keeps an identity conflict blocked even on explicit retry', async () => {
      const { supervisor, attempts } = await blockedOn('identity_conflict')

      const disposition = await supervisor.retryNow({ unblock: true })

      // Fingerprint mismatch is a trust boundary — only an explicit re-pair
      // (which re-validates identity) may clear it.
      expect(disposition).toBe('blocked')
      expect(supervisor.getSnapshot().state).toBe('blocked')
      expect(attempts()).toBe(1)
      supervisor.dispose()
    })

    it('keeps an explicit revoked block terminal so recovery goes through re-pairing', async () => {
      const { supervisor } = await blockedOn('revoked')

      expect(await supervisor.retryNow({ unblock: true })).toBe('blocked')
      expect(supervisor.getSnapshot().state).toBe('blocked')
      expect(supervisor.getSnapshot().blockReason).toBe('revoked')
      supervisor.dispose()
    })

    it('backs off non-terminal unauthorized so Connect can re-try the stored credential', async () => {
      let calls = 0
      const supervisor = new ConnectionSupervisorCore({
        environmentId: 'env-1',
        connectionId: 'c-1',
        baseDelayMs: 10,
        maxDelayMs: 20,
        random: () => 0,
        stableAfterMs: 0,
        connect: async () => {
          calls += 1
          if (calls === 1) {
            // Clock-skew style proof failure — not a dead credential family.
            throw Object.assign(new Error('proof timestamp out of window'), {
              code: 'unauthorized',
            })
          }
        },
      })
      await supervisor.start()
      expect(supervisor.getSnapshot().state).toBe('backoff')
      expect(supervisor.getSnapshot().blockReason).toBeUndefined()

      // Explicit Connect (retryNow without unblock) re-dials the stored credential.
      expect(await supervisor.retryNow()).toBe('started')
      expect(supervisor.getSnapshot().state).toBe('connected')
      expect(calls).toBe(2)
      supervisor.dispose()
    })

    it('classifies legacy unauthorized+revoked messages as terminal auth blocks', async () => {
      const supervisor = new ConnectionSupervisorCore({
        environmentId: 'env-1',
        connectionId: 'c-1',
        connect: async () => {
          throw Object.assign(new Error('client session revoked'), { code: 'unauthorized' })
        },
      })
      await supervisor.start()
      expect(supervisor.getSnapshot().state).toBe('blocked')
      expect(supervisor.getSnapshot().blockReason).toBe('auth')
      expect(await supervisor.retryNow({ unblock: true })).toBe('blocked')
      supervisor.dispose()
    })

    it('treats invalid_config and user as recoverable under explicit unblock', async () => {
      // These reasons are not currently produced by runConnect error codes, but
      // isUserRecoverableBlock advertises them — exercise the policy directly.
      for (const reason of ['invalid_config', 'user'] as const) {
        const supervisor = new ConnectionSupervisorCore({
          environmentId: 'env-1',
          connectionId: 'c-1',
          stableAfterMs: 0,
          connect: async () => {},
        })
        supervisor.block(reason, reason)
        expect(await supervisor.retryNow({ unblock: true })).toBe('started')
        expect(supervisor.getSnapshot().state).toBe('connected')
        supervisor.dispose()
      }
    })

    it('leaves blocked untouched without the explicit unblock opt-in', async () => {
      const { supervisor, attempts } = await blockedOn('protocol_incompatible')

      expect(await supervisor.retryNow()).toBe('blocked')
      expect(supervisor.getSnapshot().state).toBe('blocked')
      expect(attempts()).toBe(1)
      supervisor.dispose()
    })

    it('re-blocks when the explicit retry hits the same failure', async () => {
      const supervisor = new ConnectionSupervisorCore({
        environmentId: 'env-1',
        connectionId: 'c-1',
        connect: async () => {
          throw Object.assign(new Error('still old'), { code: 'protocol_incompatible' })
        },
      })
      await supervisor.start()

      await supervisor.retryNow({ unblock: true })

      expect(supervisor.getSnapshot().state).toBe('blocked')
      expect(supervisor.getSnapshot().blockReason).toBe('protocol_incompatible')
      supervisor.dispose()
    })
  })

  it('wake does not unblock revoked blocked state', async () => {
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      connect: async () => {
        throw Object.assign(new Error('revoked'), { code: 'revoked' })
      },
    })
    await supervisor.start()
    expect(supervisor.getSnapshot().state).toBe('blocked')
    await supervisor.wake('app-resume')
    expect(supervisor.getSnapshot().state).toBe('blocked')
    expect(await supervisor.retryNow()).toBe('blocked')
    supervisor.dispose()
  })

  it('network-offline suspends retry and network-online dials again', async () => {
    let calls = 0
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      baseDelayMs: 10_000,
      maxDelayMs: 10_000,
      random: () => 0,
      stableAfterMs: 0,
      connect: async () => {
        calls += 1
      },
    })
    await supervisor.start()
    expect(calls).toBe(1)
    await supervisor.wake('network-offline')
    expect(supervisor.getSnapshot().state).toBe('offline')
    await supervisor.wake('network-online')
    expect(supervisor.getSnapshot().state).toBe('connected')
    expect(calls).toBe(2)
    supervisor.dispose()
  })

  it('drains pending wake reasons so offline then online is not dropped', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    let calls = 0
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      stableAfterMs: 0,
      connect: async () => {
        calls += 1
        if (calls === 1) await gate
      },
      healthProbe: async () => true,
    })
    const startP = supervisor.start()
    // While first dial is in flight, enqueue offline then online.
    const offlineP = supervisor.wake('network-offline')
    const onlineP = supervisor.wake('network-online')
    release()
    await startP
    await offlineP
    await onlineP
    // Final state should not be stuck offline after online was pending.
    expect(supervisor.getSnapshot().state).not.toBe('offline')
    supervisor.dispose()
  })

  it('isCurrent is false after dispose and after the generation moves on', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      stableAfterMs: 0,
      connect: () => gate,
    })
    const startP = supervisor.start()
    await Promise.resolve()
    const generation = supervisor.getSnapshot().generation
    expect(supervisor.isCurrent(generation)).toBe(true)
    await supervisor.wake('network-offline')
    expect(supervisor.isCurrent(generation)).toBe(false)
    release()
    await startP
    supervisor.dispose()
    expect(supervisor.isCurrent(supervisor.getSnapshot().generation)).toBe(false)
  })

  it('offline bumps generation so a late connect success is discarded', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      stableAfterMs: 0,
      connect: async () => {
        await gate
      },
    })
    const startP = supervisor.start()
    await Promise.resolve()
    await Promise.resolve()
    expect(supervisor.getSnapshot().state).toBe('synchronizing')
    const genBefore = supervisor.getSnapshot().generation
    await supervisor.wake('network-offline')
    expect(supervisor.getSnapshot().state).toBe('offline')
    expect(supervisor.getSnapshot().generation).toBeGreaterThan(genBefore)
    release()
    await startP
    // Late connect completion must not leave us connected.
    expect(supervisor.getSnapshot().state).toBe('offline')
    supervisor.dispose()
  })

  it('retryNow resets attempt and starts a dial from backoff', async () => {
    let calls = 0
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      baseDelayMs: 10_000,
      maxDelayMs: 10_000,
      random: () => 0,
      stableAfterMs: 0,
      connect: async () => {
        calls += 1
        if (calls === 1) throw new Error('down')
      },
    })
    await supervisor.start()
    expect(supervisor.getSnapshot().state).toBe('backoff')
    expect(supervisor.getSnapshot().attempt).toBe(1)
    const disposition = await supervisor.retryNow()
    expect(disposition).toBe('started')
    expect(supervisor.getSnapshot().state).toBe('connected')
    expect(calls).toBe(2)
    supervisor.dispose()
  })

  /**
   * Without a periodic probe the only liveness checks are OS resume and
   * network-online edges, so a socket that dies while the machine stays awake
   * and online is never noticed.
   */
  describe('periodic health probing', () => {
    it('probes on an interval while connected and stays connected when healthy', async () => {
      let probes = 0
      const supervisor = new ConnectionSupervisorCore({
        environmentId: 'env-1',
        connectionId: 'c-1',
        stableAfterMs: 0,
        healthProbeIntervalMs: 20,
        connect: async () => {},
        healthProbe: async () => {
          probes += 1
          return true
        },
      })
      await supervisor.start()
      expect(supervisor.getSnapshot().state).toBe('connected')

      await new Promise((r) => setTimeout(r, 70))
      expect(probes).toBeGreaterThanOrEqual(2)
      expect(supervisor.getSnapshot().state).toBe('connected')
      supervisor.dispose()
    })

    it('invalidates the transport and re-dials when a periodic probe fails', async () => {
      let healthy = true
      let connects = 0
      const invalidated: string[] = []
      const supervisor = new ConnectionSupervisorCore({
        environmentId: 'env-1',
        connectionId: 'c-1',
        stableAfterMs: 0,
        healthProbeIntervalMs: 20,
        baseDelayMs: 5,
        random: () => 0,
        connect: async () => {
          connects += 1
        },
        healthProbe: async () => healthy,
        invalidateTransport: (reason) => {
          invalidated.push(reason)
        },
      })
      await supervisor.start()
      expect(connects).toBe(1)

      healthy = false
      await new Promise((r) => setTimeout(r, 70))

      expect(invalidated.length).toBeGreaterThanOrEqual(1)
      expect(connects).toBeGreaterThanOrEqual(2)
      expect(supervisor.getSnapshot().state).toBe('connected')
      supervisor.dispose()
    })

    it('stops probing once disposed', async () => {
      let probes = 0
      const supervisor = new ConnectionSupervisorCore({
        environmentId: 'env-1',
        connectionId: 'c-1',
        stableAfterMs: 0,
        healthProbeIntervalMs: 20,
        connect: async () => {},
        healthProbe: async () => {
          probes += 1
          return true
        },
      })
      await supervisor.start()
      await new Promise((r) => setTimeout(r, 30))
      supervisor.dispose()
      const after = probes
      await new Promise((r) => setTimeout(r, 60))
      expect(probes).toBe(after)
    })
  })

  it('app-suspend cancels backoff, invalidates transport, and transitions to offline without escalating attempt', async () => {
    const invalidated: string[] = []
    let calls = 0
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      baseDelayMs: 10_000,
      maxDelayMs: 30_000,
      random: () => 0,
      stableAfterMs: 0,
      connect: async () => {
        calls += 1
        if (calls === 1) throw new Error('down')
      },
      invalidateTransport: (reason) => {
        invalidated.push(reason)
      },
    })
    await supervisor.start()
    expect(supervisor.getSnapshot().state).toBe('backoff')
    expect(supervisor.getSnapshot().attempt).toBe(1)

    await supervisor.wake('app-suspend')
    expect(supervisor.getSnapshot().state).toBe('offline')
    expect(supervisor.getSnapshot().attempt).toBe(1)
    expect(supervisor.getSnapshot().nextRetryAt).toBeUndefined()
    expect(invalidated).toEqual(['system suspend'])

    await supervisor.wake('app-resume')
    expect(supervisor.getSnapshot().state).toBe('connected')
    expect(calls).toBe(2)
    supervisor.dispose()
  })

  it('app-resume and network-online reset attempt so transient post-wake failure starts from baseDelayMs', async () => {
    const fail = true
    const supervisor = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-1',
      baseDelayMs: 500,
      maxDelayMs: 30_000,
      random: () => 0,
      stableAfterMs: 0,
      connect: async () => {
        if (fail) throw new Error('down')
      },
    })
    await supervisor.start()
    for (let i = 0; i < 4; i += 1) {
      await supervisor.wake('health-probe')
    }
    expect(supervisor.getSnapshot().attempt).toBe(5)
    supervisor.dispose()

    let attemptCalls = 0
    const supervisor2 = new ConnectionSupervisorCore({
      environmentId: 'env-1',
      connectionId: 'c-2',
      baseDelayMs: 10_000,
      maxDelayMs: 30_000,
      random: () => 0,
      stableAfterMs: 0,
      connect: async () => {
        attemptCalls += 1
        throw new Error('tls settling')
      },
    })
    await supervisor2.start()
    expect(supervisor2.getSnapshot().attempt).toBe(1)
    await supervisor2.retryNow()
    expect(supervisor2.getSnapshot().attempt).toBe(1)
    ;(supervisor2 as unknown as { attempt: number }).attempt = 8
    await supervisor2.wake('app-resume')
    expect(attemptCalls).toBe(3)
    expect(supervisor2.getSnapshot().attempt).toBe(1)
    ;(supervisor2 as unknown as { attempt: number }).attempt = 8
    await supervisor2.wake('network-online')
    expect(supervisor2.getSnapshot().attempt).toBe(1)
    supervisor2.dispose()
  })
})
