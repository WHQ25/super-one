import type { Experimental_DecisionStatePart } from 'ai'
import { botAllDecisionModels, type BotDecisionModel, type BotSpec } from '@superone/shared/bot'
import type { TaskBudgetController } from '@superone/runtime/bot'
import { createDecisionClient, estimateTokens, validateChoice, type DecisionRequest, type DecisionResponse } from '../decision/decide'
import { createDecisionModel } from '../decision/model'
import { resolveDecisionProvider, resolveDecisionProviderFor } from '../decision/provider'
import { DECISION_LIMITS } from '../decision/wires'
import { redactSecrets } from './bot-redaction'

type Bot = { spec: BotSpec }
type Options = { signal?: AbortSignal; budget?: TaskBudgetController }
type Model = BotDecisionModel | string
type Input = { prompt: string; context?: DecisionRequest['state']; model?: Model }
type Choices = string[] | Record<string, string>
type Request = DecisionRequest & { model?: Model }
type Failure = { unresolved: true; reason: string }
type Result = (DecisionResponse & { unresolved: false }) | Failure

function configured(bot: Bot) {
  const models = botAllDecisionModels(bot.spec)
  if (models.length) return models
  const fallback = resolveDecisionProvider()
  return fallback ? [{ credentialId: fallback.credentialId, modelId: fallback.modelId }] : []
}

export function listBotDecisionModels(bot: Bot) {
  return configured(bot).map((ref, index) => {
    const provider = resolveDecisionProviderFor(ref)
    return {
      ...ref, isDefault: index === 0, available: Boolean(provider),
      ...(provider ? {
        protocol: provider.protocol,
        questionTypes: createDecisionModel(provider).supportedQuestionTypes,
        inputs: provider.protocol === 'google-decisions'
          ? ['text', 'json', 'image', 'audio', 'video', 'document']
          : ['text', 'json', 'image'],
        limits: DECISION_LIMITS[provider.protocol],
      } : {}),
    }
  })
}

// Only inline media may cross the script boundary. Never resolve script paths,
// network sources, provider file handles or transport settings in the host.
function prepareState(state: DecisionRequest['state']): DecisionRequest['state'] {
  if (!Array.isArray(state)) return redact(state)
  // The mapped parts must stay DecisionStatePart. A bare map is contextually
  // typed against every DecisionState member, and the JSON object branch
  // widens each `type` literal to string.
  const parts: readonly Experimental_DecisionStatePart[] = state.map((part): Experimental_DecisionStatePart => {
    if (part.type === 'json') return { type: 'json', value: redact(part.value) }
    if (part.type === 'text') return { type: 'text', text: redactSecrets(part.text) }
    if (part.type !== 'file' || typeof part.mediaType !== 'string' || typeof part.data !== 'string'
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(part.data)) throw new Error('Invalid inline media')
    return { type: 'file', mediaType: part.mediaType, data: part.data }
  })
  return parts
}

function redact<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_key, v) => typeof v === 'string' ? redactSecrets(v) : v))
}

export async function askBotDecision(bot: Bot, input: Request, options: Options = {}): Promise<Result> {
  const { signal, budget } = options
  signal?.throwIfAborted()
  budget?.assertActive()
  const models = configured(bot)
  const requested = input.model
  const refs = requested === undefined ? models.slice(0, 1) : models.filter(ref =>
    typeof requested === 'string' ? ref.modelId === requested :
      ref.modelId === requested?.modelId && ref.credentialId === requested?.credentialId)
  if (refs.length !== 1) return { unresolved: true, reason: requested === undefined ? 'unavailable' : 'unknown_model' }
  const provider = resolveDecisionProviderFor(refs[0])
  if (!provider) return { unresolved: true, reason: 'unavailable' }
  const model = createDecisionModel(provider)
  let request: DecisionRequest
  try {
    const questions = redact(input.questions)
    if (!Object.keys(questions).length) return { unresolved: true, reason: 'invalid_questions' }
    if (Object.values(questions).some(q => !model.supportedQuestionTypes.includes(q.type))) {
      return { unresolved: true, reason: 'unsupported_question' }
    }
    request = { questions, state: prepareState(input.state) }
  } catch {
    return { unresolved: true, reason: 'invalid_input' }
  }
  const slot = budget?.reserve({ estimatedTokens: estimateTokens(request), pricingKnown: false })
  if (slot && !slot.ok) return { unresolved: true, reason: slot.code }
  let result: DecisionResponse | undefined
  try {
    const client = createDecisionClient({ model, limits: DECISION_LIMITS[provider.protocol] })
    result = await client.ask(request, signal)
    for (const [key, q] of Object.entries(request.questions)) {
      if (q.type === 'choice' && !validateChoice(result.answers[key], Object.keys(q.criteria))) {
        return { unresolved: true, reason: 'invalid_answer' }
      }
    }
    return { ...result, unresolved: false }
  } catch (err) {
    signal?.throwIfAborted()
    return { unresolved: true, reason: err instanceof Error && err.message.includes('over budget') ? 'over_budget' : 'decision_failed' }
  } finally {
    slot?.reservation.release({
      inputTokens: result?.usage.input_tokens ?? estimateTokens(request),
      outputTokens: result?.usage.output_tokens, pricingKnown: false,
    })
  }
}

function criteriaOf(choices: Choices) {
  return Array.isArray(choices) ? Object.fromEntries(choices.map(c => [c, ''])) : choices
}

function ask(bot: Bot, input: Input, questions: DecisionRequest['questions'], options?: Options) {
  return askBotDecision(bot, { state: input.context ?? input.prompt, questions, model: input.model }, options)
}

export async function runBotDecisionChoose(bot: Bot, input: Input & { choices: Choices }, options?: Options) {
  const result = await ask(bot, input, {
    pick: { type: 'choice', instructions: input.prompt, criteria: criteriaOf(input.choices) },
  }, options)
  if (result.unresolved) return { ...result, choice: null }
  const answer = result.answers.pick
  if (answer.type !== 'choice') throw new Error('Expected choice')
  return { choice: answer.choice, probabilities: answer.probabilities, unresolved: false }
}

export async function runBotDecisionBoolean(bot: Bot, input: Input, options?: Options) {
  const result = await ask(bot, input, { yn: { type: 'boolean', instructions: input.prompt } }, options)
  if (result.unresolved) return { ...result, answer: null }
  const answer = result.answers.yn
  if (answer.type !== 'boolean') throw new Error('Expected boolean')
  return { answer: answer.probability >= 0.5, probability: answer.probability, unresolved: false }
}

export function decisionMethods(bot: Bot, options: Options) {
  return {
    models: () => listBotDecisionModels(bot),
    ask: (input: Request) => askBotDecision(bot, input, options),
    score: async (input: Input & { criteria: string[] }) => {
      const r = await ask(bot, input, { rating: { type: 'score', instructions: input.prompt, criteria: input.criteria } }, options)
      return r.unresolved ? { ...r, score: null } : { ...r.answers.rating, unresolved: false }
    },
    box: async (input: Input) => {
      const r = await ask(bot, input, { region: { type: 'box', instructions: input.prompt } }, options)
      return r.unresolved ? { ...r, box: null } : { ...r.answers.region, unresolved: false }
    },
    chooseMany: async (input: Input & { choices: Choices; threshold?: number }) => {
      const threshold = input.threshold ?? 0.5
      if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw new Error('threshold must be in [0, 1]')
      const entries = Object.entries(criteriaOf(input.choices))
      if (!entries.length) return { choices: [], probabilities: {}, unresolved: false }
      const questions = Object.fromEntries(entries.map(([key, description], i) => [
        'q' + i, { type: 'boolean' as const, instructions: input.prompt + '\nShould this option be selected? ' + JSON.stringify({ key, description }) },
      ]))
      const result = await ask(bot, input, questions, options)
      if (result.unresolved) return { ...result, choices: [] }
      const probabilities = Object.fromEntries(entries.map(([key], i) => {
        const answer = result.answers['q' + i]
        if (answer.type !== 'boolean') throw new Error('Expected boolean')
        return [key, answer.probability]
      }))
      const choices = Object.keys(probabilities).filter(k => probabilities[k] >= threshold)
        .sort((a, b) => probabilities[b] - probabilities[a])
      return { choices, probabilities, unresolved: false }
    },
  }
}
