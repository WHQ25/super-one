import type { AgentRunConfig, HarnessId } from '@superone/shared/agent-types'
import { resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import type { PerSessionState } from '@/stores/chat-store/types'
import { acpAntigravityStrategy, acpGrokStrategy } from './acp/strategy'
import { claudeStrategy } from './claude/strategy'
import { codexStrategy } from './codex/strategy'
import { cursorStrategy } from './cursor/strategy'
import { dshStrategy } from './dsh/strategy'
import { opencodeStrategy } from './opencode/strategy'
import type { HarnessStrategy, PlanModeFields, SeedContext } from './strategy'

export const HARNESS_STRATEGIES: { [H in HarnessId]: HarnessStrategy } = {
  claude: claudeStrategy,
  codex: codexStrategy,
  'acp-grok': acpGrokStrategy,
  'acp-antigravity': acpAntigravityStrategy,
  opencode: opencodeStrategy,
  cursor: cursorStrategy,
  dsh: dshStrategy,
}

/**
 * Seed a fresh session for `harness`. Codex keeps separate picker fields that
 * a later switch to Codex reads as-is, so every new session also starts on
 * Codex's catalog default.
 */
export function seedNewSession(session: PerSessionState, harness: HarnessId, context: SeedContext): void {
  HARNESS_STRATEGIES[harness].seed(session, context)
  if (HARNESS_STRATEGIES[harness] !== codexStrategy) codexStrategy.seed(session, context)
}

export type { PlanModeFields }

/** Whether a session is in its harness's plan mode. */
export function inPlanMode(harness: HarnessId, session: PlanModeFields): boolean {
  return HARNESS_STRATEGIES[harness].inPlanMode?.(session) ?? session.permissionMode === 'plan'
}

export function supportsAutomationHarness(harness: HarnessId): boolean {
  return Boolean(HARNESS_STRATEGIES[harness].automationConfig)
}

export function harnessForAutomationConfig(config: AgentRunConfig): HarnessId {
  return resolveLegacyHarnessId(config.type, {
    acpAgentId: 'acpAgentId' in config ? config.acpAgentId : null,
  }) ?? 'claude'
}
