import { describe, expect, it, vi } from 'vitest'
import { createCachedScanSlot } from './storage-scan-cache'

describe('createCachedScanSlot', () => {
  it('caches results within TTL and re-fetches after expiry or invalidation', async () => {
    let clock = 1000
    const slot = createCachedScanSlot<number>(30_000, () => clock)
    const loader = vi.fn<(_signal: AbortSignal) => Promise<number>>()
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(3)

    expect(await slot.run(loader, { senderId: 1 })).toBe(1)
    expect(await slot.run(loader, { senderId: 1 })).toBe(1)
    expect(loader).toHaveBeenCalledTimes(1)

    clock += 30_000
    expect(await slot.run(loader, { senderId: 1 })).toBe(2)
    expect(loader).toHaveBeenCalledTimes(2)

    slot.invalidate()
    expect(await slot.run(loader, { senderId: 1 })).toBe(3)
    expect(loader).toHaveBeenCalledTimes(3)
  })

  it('deduplicates concurrent callers and only aborts when the last waiter cancels', async () => {
    const slot = createCachedScanSlot<string>(30_000)
    let capturedSignal: AbortSignal | undefined
    let resolveLoad: (value: string) => void = () => {}
    const loader = vi.fn((signal: AbortSignal) => {
      capturedSignal = signal
      return new Promise<string>((resolve, reject) => {
        resolveLoad = resolve
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
      })
    })

    const p1 = slot.run(loader, { senderId: 10 })
    const p2 = slot.run(loader, { senderId: 20 })
    expect(loader).toHaveBeenCalledTimes(1)

    slot.cancel(99)
    expect(capturedSignal?.aborted).toBe(false)

    slot.cancel(10)
    expect(capturedSignal?.aborted).toBe(false)

    slot.cancel(20)
    expect(capturedSignal?.aborted).toBe(true)
    await expect(p1).rejects.toThrow('aborted')
    await expect(p2).rejects.toThrow('aborted')

    resolveLoad('late')
  })

  it('starts a fresh scan cleanly after cancelling a previous one', async () => {
    const slot = createCachedScanSlot<string>(30_000)
    const signals: AbortSignal[] = []
    let finishSecond: (value: string) => void = () => {}

    const first = slot.run((signal) => {
      signals.push(signal)
      return new Promise<string>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
      })
    }, { senderId: 1 })

    slot.cancel(1)
    await expect(first).rejects.toThrow('aborted')
    expect(signals[0]?.aborted).toBe(true)

    const second = slot.run((signal) => {
      signals.push(signal)
      return new Promise<string>((resolve) => {
        finishSecond = resolve
      })
    }, { senderId: 1 })

    expect(signals[1]?.aborted).toBe(false)
    finishSecond('fresh')
    expect(await second).toBe('fresh')
  })

  it('does not cache a result that was invalidated while in flight', async () => {
    const slot = createCachedScanSlot<string>(30_000)
    let resolveFirst: (value: string) => void = () => {}
    const p1 = slot.run(() => new Promise<string>((resolve) => { resolveFirst = resolve }), { senderId: 1 })

    slot.invalidate()
    resolveFirst('stale')
    expect(await p1).toBe('stale')

    const nextLoader = vi.fn().mockResolvedValue('updated')
    expect(await slot.run(nextLoader, { senderId: 1 })).toBe('updated')
    expect(nextLoader).toHaveBeenCalledTimes(1)
  })
})
