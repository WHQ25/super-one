import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Asks the user on the host of a session that runs on another machine. That
 * session has no chat on this desktop for `device_request_control` to raise
 * its prompt in, so the Host Action that carried the call asks its host
 * instead (`environment/host-action-executor.ts`). Resolves approved only for
 * an explicit yes; `reason` says why nothing was asked.
 */
export type CallerConfirm = (question: string) => Promise<{ approved: boolean; reason?: string }>

const scope = new AsyncLocalStorage<CallerConfirm>()

/** Runs one routed tool call with its caller's confirm in reach. */
export function withCallerConfirm<T>(confirm: CallerConfirm, run: () => Promise<T>): Promise<T> {
  return scope.run(confirm, run)
}

export function currentCallerConfirm(): CallerConfirm | undefined {
  return scope.getStore()
}
