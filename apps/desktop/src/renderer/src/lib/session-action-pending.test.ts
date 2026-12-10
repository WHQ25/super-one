import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearSessionActionPending,
  getSessionDeletePhase,
  isSessionSettlePending,
  runSessionDelete,
  SESSION_ROW_COLLAPSE_MS,
  setSessionSettlePending,
  withSessionSettlePending,
} from './session-action-pending'

const FOLDER = 'remote:node:/srv/app'

beforeEach(() => {
  clearSessionActionPending()
})

describe('withSessionSettlePending', () => {
  it('marks the session until the work finishes', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const flight = withSessionSettlePending(FOLDER, 's1', () => gate)
    expect(isSessionSettlePending(FOLDER, 's1')).toBe(true)
    expect(isSessionSettlePending(FOLDER, 'other')).toBe(false)
    release()
    await flight
    expect(isSessionSettlePending(FOLDER, 's1')).toBe(false)
  })

  it('ignores a second call until the first finishes', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let runs = 0
    const first = withSessionSettlePending(FOLDER, 's1', async () => {
      runs += 1
      await gate
    })
    const second = await withSessionSettlePending(FOLDER, 's1', async () => {
      runs += 1
    })
    expect(second).toBeUndefined()
    expect(runs).toBe(1)
    expect(isSessionSettlePending(FOLDER, 's1')).toBe(true)
    release()
    await first
    expect(isSessionSettlePending(FOLDER, 's1')).toBe(false)
  })

  it('clears the mark when the work fails', async () => {
    await expect(withSessionSettlePending(FOLDER, 's1', async () => {
      throw new Error('offline')
    })).rejects.toThrow('offline')
    expect(isSessionSettlePending(FOLDER, 's1')).toBe(false)
  })
})

describe('runSessionDelete', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows deleting through the call, collapses, then commits and clears', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const commit = vi.fn(() => {
      expect(getSessionDeletePhase(FOLDER, 's1')).toBe('removing')
    })
    const flight = runSessionDelete(FOLDER, 's1', { remove: () => gate, commit })
    expect(getSessionDeletePhase(FOLDER, 's1')).toBe('deleting')
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessionDeletePhase(FOLDER, 's1')).toBe('removing')
    expect(commit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(SESSION_ROW_COLLAPSE_MS)
    await expect(flight).resolves.toBe(true)
    expect(commit).toHaveBeenCalledOnce()
    expect(getSessionDeletePhase(FOLDER, 's1')).toBeNull()
  })

  it('ignores a second delete while the first is in flight, and does not block on a settle', async () => {
    setSessionSettlePending(FOLDER, 's1', true)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const remove = vi.fn(() => gate)
    const first = runSessionDelete(FOLDER, 's1', { remove, commit: () => {} })
    await expect(runSessionDelete(FOLDER, 's1', { remove, commit: () => {} })).resolves.toBe(false)
    expect(remove).toHaveBeenCalledOnce()
    release()
    await expect(first).resolves.toBe(true)
  })

  it('marks a failure for the shake, rethrows, and lets a retry start at once', async () => {
    vi.useFakeTimers()
    const commit = vi.fn()
    await expect(runSessionDelete(FOLDER, 's1', {
      remove: async () => { throw new Error('offline') },
      commit,
    })).rejects.toThrow('offline')
    expect(commit).not.toHaveBeenCalled()
    expect(getSessionDeletePhase(FOLDER, 's1')).toBe('failed')

    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const retry = runSessionDelete(FOLDER, 's1', { remove: () => gate, commit })
    expect(getSessionDeletePhase(FOLDER, 's1')).toBe('deleting')
    // The shake timer from the failure must not clear the retry.
    await vi.advanceTimersByTimeAsync(1000)
    expect(getSessionDeletePhase(FOLDER, 's1')).toBe('deleting')
    release()
    await vi.advanceTimersByTimeAsync(SESSION_ROW_COLLAPSE_MS)
    await expect(retry).resolves.toBe(true)
    expect(getSessionDeletePhase(FOLDER, 's1')).toBeNull()
  })

  it('clears the failure mark after the shake', async () => {
    vi.useFakeTimers()
    await expect(runSessionDelete(FOLDER, 's1', {
      remove: async () => { throw new Error('offline') },
      commit: () => {},
    })).rejects.toThrow('offline')
    await vi.advanceTimersByTimeAsync(1000)
    expect(getSessionDeletePhase(FOLDER, 's1')).toBeNull()
  })
})
