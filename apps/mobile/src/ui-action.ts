import { isAbortError, SessionTransitionSupersededError } from './session-transition'

const TRANSIENT_CHANNEL_STATUS = new Set(['channel restarted', 'connection replaced', 'desktop disconnected'])

/** Handshake replacement is how a relay link comes up. It is not a failure the user can act on. */
export function isTransientChannelStatus(message: string): boolean {
  return TRANSIENT_CHANNEL_STATUS.has(message)
}

export function errorMessage(error: unknown, fallback: string): string {
  // A newer session switch already owns the screen. Neither cancellation is a failure to report.
  if (error instanceof SessionTransitionSupersededError || isAbortError(error)) return ''
  if (error instanceof Error && isTransientChannelStatus(error.message)) return fallback
  return error instanceof Error && error.message ? error.message : fallback
}

/** Captures both synchronous native/send failures and rejected RPC promises. */
export function runUiAction(
  action: () => unknown | PromiseLike<unknown>,
  onError: (message: string) => void,
  fallback = 'action failed',
): void {
  void runUiActionResult(action, onError, fallback)
}

/** `runUiAction` that resolves whether the action succeeded, so a prompt can leave its sending state. */
export function runUiActionResult(
  action: () => unknown | PromiseLike<unknown>,
  onError: (message: string) => void,
  fallback = 'action failed',
): Promise<boolean> {
  const report = (error: unknown) => {
    const message = errorMessage(error, fallback)
    if (message) onError(message)
    return false
  }
  try {
    return Promise.resolve(action()).then(() => true, report)
  } catch (error) {
    return Promise.resolve(report(error))
  }
}
