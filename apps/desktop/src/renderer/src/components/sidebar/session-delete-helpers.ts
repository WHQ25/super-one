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
  switch (provider) {
    case 'claude':
      return { kind: 'cli', displayName: 'Claude Code CLI', resumeCommand: `claude --resume ${sessionId}` }
    case 'codex':
      return { kind: 'cli', displayName: 'Codex CLI', resumeCommand: `codex resume ${sessionId}` }
    case 'opencode':
      return { kind: 'cli', displayName: 'OpenCode CLI', resumeCommand: `opencode -s ${sessionId}` }
    default:
      return {
        kind: 'app',
        displayName: provider === 'dsh' ? 'DeepSeek Harness' : HARNESS_CAPABILITIES[provider].displayName,
      }
  }
}
