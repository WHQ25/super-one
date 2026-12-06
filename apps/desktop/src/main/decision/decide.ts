/**
 * Asking a decision model: the AI SDK's `experimental_decide` plus what a
 * caller acting on the answers needs around it — a pre-flight token budget,
 * errors that name the model, and strict readers for the answers.
 *
 * A request is all or nothing: a refused or malformed answer fails the whole
 * call, so no caller acts on a partial set of answers.
 */

import { APICallError, experimental_decide, RetryError, type Experimental_DecisionState } from 'ai'
import type { Experimental_DecisionModelV4, Experimental_DecisionModelV4Answer, Experimental_DecisionModelV4Question } from '@ai-sdk/provider'
import type { DecisionLimits } from './model'

/** The question types callers ask today; `score` and `box` join here when one needs them. */
export type DecisionQuestion = Extract<Experimental_DecisionModelV4Question, { type: 'boolean' | 'choice' }>
export type DecisionAnswer = Exclude<Experimental_DecisionModelV4Answer, { type: 'refusal' }>

/** Questions are answered independently against the same state. */
export interface DecisionRequest {
  state: Experimental_DecisionState
  questions: Record<string, DecisionQuestion>
}

export interface DecisionResponse {
  answers: Record<string, DecisionAnswer>
  /** The model the vendor reports, which may be an alias of the one requested. */
  model: string
  usage: { input_tokens?: number; output_tokens?: number }
  latencyMs: number
}

function isUnit(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1
}

/** P(yes) of a `boolean` answer, or nothing. */
export function readProbability(answer: unknown): number | null {
  if (!answer || typeof answer !== 'object') return null
  const p = (answer as { probability?: unknown }).probability
  return isUnit(p) ? p : null
}

/**
 * A choice answer is only trusted when it names an offered option, covers every
 * option with a probability, sums to one, and puts the chosen option on top.
 * Anything else — a model that returns no distribution included — is "no answer".
 */
export function validateChoice(answer: unknown, options: readonly string[]): { choice: string; probabilities: Record<string, number> } | null {
  if (!answer || typeof answer !== 'object') return null
  const { choice, probabilities } = answer as { choice?: unknown; probabilities?: Record<string, unknown> }
  if (typeof choice !== 'string' || !options.includes(choice)) return null
  if (!probabilities || typeof probabilities !== 'object') return null
  const keys = Object.keys(probabilities)
  if (keys.length !== options.length || !options.every((o) => isUnit(probabilities[o]))) return null
  const distribution = probabilities as Record<string, number>
  const sum = options.reduce((acc, o) => acc + distribution[o], 0)
  if (Math.abs(sum - 1) > 0.02) return null
  const max = Math.max(...options.map((o) => distribution[o]))
  if (distribution[choice] < max - 1e-6) return null
  return { choice, probabilities: { ...distribution } }
}

/** ~4 chars per token is the vendors' own rule of thumb; used only for the pre-flight budget check. */
export function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4)
}

export function assertWithinBudget(request: DecisionRequest, limits: DecisionLimits, label = 'Decision model'): void {
  const stateTokens = estimateTokens(request.state)
  let longest = 0
  let all = 0
  for (const question of Object.values(request.questions)) {
    const n = estimateTokens(question)
    all += n
    if (n > longest) longest = n
  }
  if (stateTokens + longest > (limits.perQuestion ?? limits.total) || stateTokens + all > limits.total) {
    throw new Error(`${label} request over budget: state≈${stateTokens} tokens, questions≈${all}`)
  }
}

export interface DecisionClientOptions {
  model: Experimental_DecisionModelV4
  limits: DecisionLimits
  /** How errors name the model. */
  label?: string
  /** Where the user fixes a rejected key; appended to the 401 message. */
  authHint?: string
}

export function createDecisionClient(options: DecisionClientOptions) {
  const { model, limits, label = 'Decision model', authHint } = options

  function failure(err: unknown): Error {
    const last = RetryError.isInstance(err) ? err.lastError : err
    if (APICallError.isInstance(last) && last.statusCode === 401) {
      return new Error(`${label} rejected the API key (401).${authHint ? ` ${authHint}` : ''}`, { cause: err })
    }
    return new Error(`${label} request failed: ${last instanceof Error ? last.message : String(last)}`, { cause: err })
  }

  async function ask(request: DecisionRequest, signal?: AbortSignal): Promise<DecisionResponse> {
    assertWithinBudget(request, limits, label)
    const started = Date.now()
    try {
      const result = await experimental_decide({ model, state: request.state, questions: request.questions, abortSignal: signal })
      return {
        answers: result.answers,
        model: result.response.modelId,
        usage: {
          ...(result.usage.inputTokens != null ? { input_tokens: result.usage.inputTokens } : {}),
          ...(result.usage.outputTokens != null ? { output_tokens: result.usage.outputTokens } : {}),
        },
        latencyMs: Date.now() - started,
      }
    } catch (err) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : err
      throw failure(err)
    }
  }

  return { ask, model: model.modelId }
}

export type DecisionClient = ReturnType<typeof createDecisionClient>
