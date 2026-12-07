/**
 * The wire formats a decision request can be spoken over, and what each one
 * allows. Kept free of the AI SDK providers so code that only resolves or
 * lists decision providers does not load them.
 */

import type { WireProtocol } from '@superone/shared/platform-registry'

export type DecisionProtocol = Extract<WireProtocol, 'typesafe-systemone' | 'openai-decisions' | 'google-decisions'>

/** Token ceilings checked before sending. `perQuestion` covers state + the longest question. */
export interface DecisionLimits {
  total: number
  perQuestion?: number
}

/** Each wire's documented context ceiling. */
export const DECISION_LIMITS: Record<DecisionProtocol, DecisionLimits> = {
  'typesafe-systemone': { total: 64_000, perQuestion: 32_000 },
  'openai-decisions': { total: 922_000 },
  'google-decisions': { total: 262_144 },
}

export function isDecisionProtocol(protocol: string): protocol is DecisionProtocol {
  return protocol in DECISION_LIMITS
}
