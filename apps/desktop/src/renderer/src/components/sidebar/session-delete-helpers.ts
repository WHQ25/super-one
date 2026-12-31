import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import type { HarnessId } from '@superone/shared/agent-types'

export type SessionProvider = HarnessId

const SKIP_DELETE_CONFIRM_KEY = 'super-one.skip-delete-session-confirm'

export function shouldSkipDeleteConfirm(): boolean {
  return globalThis.localStorage?.getItem(SKIP_DELETE_CONFIRM_KEY) === 'true'
}

export function setSkipDeleteConfirm(): void {
  globalThis.localStorage?.setItem(SKIP_DELETE_CONFIRM_KEY, 'true')
}

export type SessionRecovery =
  | { kind: 'cli'; displayName: string; resumeCommand: string }
  | { kind: 'app'; displayName: string; resumeCommand?: undefined }

export function getDeleteSessionRecovery(provider: SessionProvider, sessionId: string): SessionRecovery {
  const { cliResume, displayName } = HARNESS_CAPABILITIES[provider]
  if (!cliResume) return { kind: 'app', displayName }
  return {
    kind: 'cli',
    displayName: cliResume.displayName,
    resumeCommand: `${cliResume.commandPrefix} ${sessionId}`,
  }
}
