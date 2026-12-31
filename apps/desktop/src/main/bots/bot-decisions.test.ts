import { describe, expect, it, vi } from 'vitest'
import type { BotSpec } from '@superone/shared/bot'
import { TaskBudgetController } from '@superone/runtime/bot'
import { askBotDecision, decisionMethods, listBotDecisionModels, runBotDecisionBoolean, runBotDecisionChoose } from './bot-decisions'
import { resolveDecisionProviderFor } from '../decision/provider'

vi.mock('../decision/provider', () => ({ resolveDecisionProviderFor: vi.fn(), resolveDecisionProvider: () => null }))

const bot = { spec: {
  version: 1, name: 'Example', description: '', computer: { kind: 'host' }, runtime: { harnessId: 'claude' },
  decisionModel: { credentialId: 'a', modelId: 'jev' }, decisionModels: [{ credentialId: 'b', modelId: 'other' }],
} satisfies BotSpec }

function provider(answers: unknown) {
  const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify({ model: 'actual', answers, usage: { input_tokens: 17, output_tokens: 4 } })))
  vi.mocked(resolveDecisionProviderFor).mockImplementation(ref => ref && ({
    ...ref, protocol: ref.modelId === 'jev' ? 'typesafe-systemone' : 'google-decisions',
    apiKey: 'private-key', fetch,
  }) || null)
  return fetch
}

describe('Behavior decision API', () => {
  it('shares redacted state across independent mixed questions and preserves scores and distributions', async () => {
    const fetch = provider({
      rate: { type: 'score', score: 1.6, probabilities: { 0: 0, 1: 0.4, 2: 0.6 } },
      ok: { type: 'noul', noul: 0.75 },
    })
    const budget = new TaskBudgetController({ maxCalls: 1 })
    const api = decisionMethods(bot, { budget })
    const input = {
      state: { message: 'token=testcredential123' },
      questions: {
        rate: { type: 'score' as const, instructions: 'Rate quality', criteria: ['bad', 'ok', 'great'] },
        ok: { type: 'boolean' as const, instructions: 'Ready?' },
      },
    }
    expect(await api.ask(input)).toMatchObject({
      unresolved: false, model: 'actual', usage: { input_tokens: 17, output_tokens: 4 },
      answers: { rate: { score: 1.6, probabilities: { 2: 0.6 } }, ok: { probability: 0.75 } },
    })
    expect(await api.ask(input)).toMatchObject({ unresolved: true, reason: 'budget_exceeded' })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][1]?.body).not.toContain('testcredential123')
    expect(budget.snapshot()).toMatchObject({ calls: 1, inputTokens: 17, outputTokens: 4 })
  })

  it('filters using independent probabilities, including empty matches, in one request', async () => {
    const fetch = provider({ q0: { type: 'noul', noul: 0.78 }, q1: { type: 'noul', noul: 0.93 }, q2: { type: 'noul', noul: 0.1 } })
    const api = decisionMethods(bot, {})
    const input = { prompt: 'Select relevant tasks', choices: { a: 'A', b: 'B', c: 'C' } }
    expect(await api.chooseMany(input)).toEqual({ unresolved: false, choices: ['b', 'a'], probabilities: { a: 0.78, b: 0.93, c: 0.1 } })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await api.chooseMany({ ...input, threshold: 0.99 })).toMatchObject({ choices: [], unresolved: false })
    await expect(api.chooseMany({ ...input, threshold: -1 })).rejects.toThrow('threshold')
  })

  it('keeps old fields and exposes probability, scores and boxes', async () => {
    provider({ yn: { type: 'noul', noul: 0.1 } })
    expect(await runBotDecisionBoolean(bot, { prompt: 'Yes?' })).toMatchObject({ answer: false, probability: 0.1 })
    provider({ pick: { type: 'choice', choice: 'a', probabilities: { a: 0.8, b: 0.2 } } })
    expect(await runBotDecisionChoose(bot, { prompt: 'Pick', choices: ['a', 'b'] })).toMatchObject({ choice: 'a', probabilities: { a: 0.8 } })
    const api = decisionMethods(bot, {})
    provider({ rating: { type: 'score', score: 0.4, probabilities: { 0: 0.6, 1: 0.4 } } })
    expect(await api.score({ prompt: 'Rate', criteria: ['low', 'high'] })).toMatchObject({ score: 0.4 })
    const box = { left: 0.2, top: 0.1, right: 0.4, bottom: 0.3 }
    const fetch = provider({ region: { type: 'box', box } })
    expect(await api.box({ prompt: 'Find', context: [{ type: 'file', mediaType: 'image/png', data: 'aGVsbG8=' }] }))
      .toMatchObject({ box, unresolved: false })
    expect(fetch.mock.calls[0][1]?.body).toBeInstanceOf(FormData)
  })

  it('only uses configured models, rejects unsupported questions, refuses partial answers and never exposes keys', async () => {
    const fetch = provider({})
    const models = listBotDecisionModels(bot)
    expect(JSON.stringify(models)).not.toContain('private-key')
    expect(models[0].questionTypes).toContain('box')
    expect(models[1].questionTypes).not.toContain('box')
    const api = decisionMethods(bot, {})
    expect(await api.box({ model: models[1], prompt: 'Find' })).toMatchObject({ unresolved: true, reason: 'unsupported_question' })
    expect(await api.box({ model: 'not-enabled', prompt: 'Find' })).toMatchObject({ unresolved: true, reason: 'unknown_model' })
    expect(fetch).not.toHaveBeenCalled()
    expect(await askBotDecision(bot, { state: 'input', questions: { x: { type: 'boolean', instructions: 'Ready?' } } }))
      .toEqual({ unresolved: true, reason: 'decision_failed' })
  })
})
