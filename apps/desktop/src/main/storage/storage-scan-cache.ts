export interface CachedScanRunOptions {
  senderId?: number
  force?: boolean
}

export interface CachedScanSlot<T> {
  run(loader: (signal: AbortSignal) => Promise<T>, options?: CachedScanRunOptions): Promise<T>
  cancel(senderId?: number): void
  invalidate(): void
}

export function createCachedScanSlot<T>(ttlMs: number, now: () => number = Date.now): CachedScanSlot<T> {
  let cache: { value: T; expiresAt: number } | null = null
  let generation = 0
  let inFlight: {
    promise: Promise<T>
    controller: AbortController
    waiters: Set<number>
    generation: number
  } | null = null

  function abortIfOrphaned(job: NonNullable<typeof inFlight>): void {
    if (job.waiters.size === 0) {
      if (inFlight === job) inFlight = null
      job.controller.abort()
    }
  }

  return {
    run(loader, options = {}) {
      const { senderId, force = false } = options
      if (!force && cache && now() < cache.expiresAt) {
        return Promise.resolve(cache.value)
      }
      if (!force && inFlight && inFlight.generation === generation) {
        if (senderId !== undefined) inFlight.waiters.add(senderId)
        return inFlight.promise
      }
      if (inFlight && senderId !== undefined && inFlight.waiters.has(senderId)) {
        inFlight.waiters.delete(senderId)
        abortIfOrphaned(inFlight)
      }
      const gen = generation
      const controller = new AbortController()
      const waiters = new Set<number>()
      if (senderId !== undefined) waiters.add(senderId)

      const job: NonNullable<typeof inFlight> = {
        promise: Promise.resolve(undefined as T),
        controller,
        waiters,
        generation: gen,
      }

      job.promise = loader(controller.signal).then((value) => {
        if (!controller.signal.aborted && gen === generation) {
          cache = { value, expiresAt: now() + ttlMs }
        }
        return value
      }).finally(() => {
        if (inFlight === job) inFlight = null
      })

      inFlight = job
      return job.promise
    },

    cancel(senderId) {
      if (!inFlight) return
      const job = inFlight
      if (senderId === undefined) {
        job.waiters.clear()
        inFlight = null
        job.controller.abort()
        return
      }
      if (!job.waiters.has(senderId)) return
      job.waiters.delete(senderId)
      abortIfOrphaned(job)
    },

    invalidate() {
      generation += 1
      cache = null
    },
  }
}
