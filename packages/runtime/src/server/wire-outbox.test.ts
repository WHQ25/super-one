import { describe, expect, it, vi } from 'vitest'
import { WireOutbox } from './wire-outbox'

describe('WireOutbox', () => {
  it('writes control before queued stream frames and holds frames while the socket is full', () => {
    vi.useFakeTimers()
    let buffered = 0
    const written: string[] = []
    const outbox = new WireOutbox({ write: (frame) => { written.push(String(frame)); buffered += frame.length }, buffered: () => buffered, highWaterBytes: 4 })
    outbox.send(['s1', 's2', 's3'], 'stream')
    expect(written).toEqual(['s1', 's2', 's3'])
    expect(outbox.congested()).toBe(true)
    outbox.send(['s4'], 'stream')
    outbox.send(['c1'], 'control')
    expect(written).toEqual(['s1', 's2', 's3'])
    const drained = vi.fn()
    outbox.onDrain(drained)
    buffered = 0
    vi.advanceTimersByTime(20)
    expect(written).toEqual(['s1', 's2', 's3', 'c1', 's4'])
    buffered = 0
    vi.advanceTimersByTime(20)
    expect(outbox.congested()).toBe(false)
    expect(drained).toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('sends tunnel frames last, below their own mark, without counting them as congestion', () => {
    vi.useFakeTimers()
    let buffered = 0
    const written: string[] = []
    const outbox = new WireOutbox({
      write: (frame) => { written.push(String(frame)); buffered += frame.length },
      buffered: () => buffered,
      highWaterBytes: 8,
      tunnelHighWaterBytes: 2,
    })
    outbox.send(['t1', 't2', 't3'], 'tunnel')
    // t1 fits under the tunnel mark, t2 lands on it, t3 waits.
    expect(written).toEqual(['t1', 't2'])
    expect(outbox.congested()).toBe(false)

    // The socket is above the tunnel mark but below the main one: other lanes still go at once.
    outbox.send(['s1'], 'stream')
    outbox.send(['c1'], 'control')
    expect(written).toEqual(['t1', 't2', 's1', 'c1'])

    buffered = 0
    vi.advanceTimersByTime(20)
    expect(written).toEqual(['t1', 't2', 's1', 'c1', 't3'])
    outbox.close()
    vi.useRealTimers()
  })
})
