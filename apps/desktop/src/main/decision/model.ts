/**
 * System One (typed decision) models behind one interface: the AI SDK's
 * `Experimental_DecisionModelV4`. A wire protocol plus a key and a model id
 * becomes a model; `decide.ts` asks it.
 *
 * The contract is experimental upstream and may change in a patch release, so
 * `ai` and the `@ai-sdk/*` providers move only through the lockfile.
 */

import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import type { Experimental_DecisionModelV4 } from '@ai-sdk/provider'
import { createTypeSafeAi } from '@ai-sdk/typesafe-ai'

/** Wire formats a decision request can be spoken over. */
export type DecisionProtocol = 'typesafe-systemone' | 'openai-decisions' | 'google-decisions'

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

export interface DecisionModelConfig {
  protocol: DecisionProtocol
  apiKey: string
  modelId: string
  /** The provider's own default when absent. */
  baseURL?: string
  fetch?: typeof fetch
}

/** These models answer in well under a second; an attempt past this is an outage, not slowness. */
const ATTEMPT_TIMEOUT_MS = 10_000

function withAttemptTimeout(doFetch: typeof fetch): typeof fetch {
  return (input, init) => {
    const timeout = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)
    return doFetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout })
  }
}

const WIRE_SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Providers send question ids to the vendor as written, and Google accepts
 * only `[A-Za-z0-9_-]{1,64}`. Callers' ids are free text (the fast loop names
 * a head after a preset key), so a request holding any other id goes out as
 * `q0`, `q1`, … and its answers come back under the caller's ids.
 */
function withWireSafeIds(model: Experimental_DecisionModelV4): Experimental_DecisionModelV4 {
  return {
    specificationVersion: 'v4',
    provider: model.provider,
    modelId: model.modelId,
    supportedQuestionTypes: model.supportedQuestionTypes,
    async doDecide(options) {
      const ids = Object.keys(options.questions)
      if (ids.every((id) => WIRE_SAFE_ID.test(id))) return model.doDecide(options)
      const wireId = (index: number): string => `q${index}`
      const result = await model.doDecide({
        ...options,
        questions: Object.fromEntries(ids.map((id, index) => [wireId(index), options.questions[id]])),
      })
      return {
        ...result,
        answers: Object.fromEntries(ids.flatMap((id, index) => (wireId(index) in result.answers ? [[id, result.answers[wireId(index)]]] : []))),
      }
    },
  }
}

export function createDecisionModel(config: DecisionModelConfig): Experimental_DecisionModelV4 {
  const settings = { apiKey: config.apiKey, baseURL: config.baseURL, fetch: withAttemptTimeout(config.fetch ?? fetch) }
  switch (config.protocol) {
    case 'typesafe-systemone':
      return createTypeSafeAi(settings).decisionModel(config.modelId)
    case 'openai-decisions':
      return withWireSafeIds(createOpenAI(settings).decisionModel(config.modelId))
    case 'google-decisions':
      return withWireSafeIds(createGoogleGenerativeAI(settings).decisionModel(config.modelId))
  }
}
