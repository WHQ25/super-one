import { describe, expect, it } from 'vitest'
import { AwakeClock, pmsetReportsFullWake } from './awake-clock'

function clock(fullWake = true) {
  let now = 1_000_000
  const subject = new AwakeClock({ now: () => now, heartbeatMs: 1_000, settleMs: 10_000, fullWake: async () => fullWake })
  return { subject, advance: (ms: number) => { now += ms }, at: () => now }
}

describe('AwakeClock', () => {
  it('waits the settle time after launch and after a sleep gap', async () => {
    const { subject, advance } = clock()
    expect(await subject.isFullyAwake()).toBe(false)
    for (let i = 0; i < 11; i++) { advance(1_000); subject.beat() }
    expect(await subject.isFullyAwake()).toBe(true)
    advance(60_000)
    expect(await subject.isFullyAwake()).toBe(false)
    for (let i = 0; i < 11; i++) { advance(1_000); subject.beat() }
    expect(await subject.isFullyAwake()).toBe(true)
  })

  it('is not awake during a Dark Wake', async () => {
    const { subject, advance } = clock(false)
    for (let i = 0; i < 11; i++) { advance(1_000); subject.beat() }
    expect(await subject.isFullyAwake()).toBe(false)
  })

  it('leaves sleep out of elapsed time and reports a sleep after a run started', () => {
    const { subject, advance, at } = clock()
    const start = at()
    advance(1_000); subject.beat()
    expect(subject.sleptSince(start)).toBe(false)
    advance(3_600_000); subject.beat()
    advance(2_000); subject.beat()
    expect(subject.sleptSince(start)).toBe(true)
    expect(subject.awakeElapsedSince(start)).toBe(3_000)
  })

  it('reads a full wake from pmset', () => {
    expect(pmsetReportsFullWake('Current System Capabilities are: CPU Graphics Audio Network')).toBe(true)
    expect(pmsetReportsFullWake('Current System Capabilities are: CPU Network')).toBe(false)
  })
})
