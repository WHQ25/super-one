import { describe, expect, it, vi } from 'vitest'
import { assertWithinBudget, createDecisionClient, readProbability, validateChoice, type DecisionRequest } from './decide'
import { createDecisionModel } from './model'
import { DECISION_LIMITS, type DecisionProtocol } from './wires'

const OPTIONS = ['a', 'b', 'c']

describe('answer readers', () => {
  it('accepts a well-formed choice and rejects every malformed shape', () => {
    const good = { type: 'choice', choice: 'a', probabilities: { a: 0.7, b: 0.2, c: 0.1 } }
    expect(validateChoice(good, OPTIONS)).toEqual({ choice: 'a', probabilities: good.probabilities })
    expect(validateChoice({ ...good, choice: 'z' }, OPTIONS)).toBeNull()
    expect(validateChoice({ ...good, probabilities: { a: 0.7, b: 0.3 } }, OPTIONS)).toBeNull()
    expect(validateChoice({ ...good, probabilities: { a: 0.5, b: 0.5, c: 0.5 } }, OPTIONS)).toBeNull()
    // The chosen option must carry the top probability.
    expect(validateChoice({ ...good, choice: 'c' }, OPTIONS)).toBeNull()
    // A model that returns no distribution gives nothing to gate on.
    expect(validateChoice({ type: 'choice', choice: 'a' }, OPTIONS)).toBeNull()
    expect(validateChoice(null, OPTIONS)).toBeNull()
  })

  it('reads a boolean probability or nothing', () => {
    expect(readProbability({ type: 'boolean', probability: 0.42 })).toBe(0.42)
    expect(readProbability({ type: 'boolean', probability: 'high' })).toBeNull()
    expect(readProbability(undefined)).toBeNull()
  })
})

/** A request in the fast loop's own style: free-JSON state, object instructions and descriptions. */
const QUESTIONS = {
  is_defect: { type: 'boolean', instructions: 'Does `message` describe a hardware defect?' },
  next: {
    type: 'choice',
    instructions: { goal: 'resolve', rules: 'Choose only an offered option.' },
    criteria: { refund: 'Refund without return.', 'open:12': { element: '[12] Escalate', role: 'button' }, none_of_these: '' },
  },
} as const satisfies DecisionRequest['questions']
const STATE = { order: { id: '8821' }, tier: 'Gold' }
const CHOICE_OPTIONS = ['refund', 'open:12', 'none_of_these']

function client(protocol: DecisionProtocol, fetch: typeof globalThis.fetch, modelId = 'm-1') {
  return createDecisionClient({
    model: createDecisionModel({ protocol, apiKey: 'secret', modelId, fetch }),
    limits: DECISION_LIMITS[protocol],
    label: 'Jev',
    authHint: 'Re-enter it.',
  })
}

function replying(reply: unknown, status = 200) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(reply), { status, headers: { 'content-type': 'application/json' } }))
}

function sent(fetch: ReturnType<typeof replying>) {
  const [url, init] = fetch.mock.calls[0]
  return { url: String(url), headers: new Headers(init?.headers), raw: init?.body as string, body: JSON.parse(init?.body as string) }
}

const TYPESAFE_REPLY = {
  model: 'jev-1.13.0',
  answers: {
    is_defect: { type: 'noul', noul: 0.94 },
    next: { type: 'choice', choice: 'refund', confidence: 0.7, probabilities: { refund: 0.8, 'open:12': 0.15, none_of_these: 0.05 } },
  },
  usage: { input_tokens: 120, output_tokens: 12 },
}

describe('typesafe-systemone', () => {
  it('sends state and questions as written, with boolean spelled noul', async () => {
    const fetch = replying(TYPESAFE_REPLY)
    const response = await client('typesafe-systemone', fetch, 'jev-1.13.0').ask({ state: STATE, questions: QUESTIONS })
    const request = sent(fetch)
    expect(request.url).toBe('https://api.typesafe.ai/v1/systemone')
    expect(request.headers.get('authorization')).toBe('Bearer secret')
    // Byte for byte what the loop sent before it asked through the AI SDK.
    expect(request.raw).toBe(JSON.stringify({
      model: 'jev-1.13.0',
      state: STATE,
      questions: { is_defect: { ...QUESTIONS.is_defect, type: 'noul' }, next: QUESTIONS.next },
    }))
    expect(readProbability(response.answers.is_defect)).toBe(0.94)
    expect(validateChoice(response.answers.next, CHOICE_OPTIONS)).toMatchObject({ choice: 'refund' })
    expect(response.model).toBe('jev-1.13.0')
    expect(response.usage).toEqual({ input_tokens: 120, output_tokens: 12 })
  })

  it('names the model and the fix when the key is rejected', async () => {
    const ask = client('typesafe-systemone', replying({ detail: 'bad key' }, 401)).ask({ state: STATE, questions: QUESTIONS })
    await expect(ask).rejects.toThrow('Jev rejected the API key (401). Re-enter it.')
  })

  it('reports other failures with the vendor message', async () => {
    const ask = client('typesafe-systemone', replying({ detail: 'max_tokens_exceeded' }, 400)).ask({ state: STATE, questions: QUESTIONS })
    await expect(ask).rejects.toThrow(/^Jev request failed: .*max_tokens_exceeded/)
  })

  it('retries a rate-limited request', async () => {
    vi.useFakeTimers()
    try {
      const fetch = vi.fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(new Response('slow down', { status: 429 }))
        .mockResolvedValueOnce(new Response(JSON.stringify(TYPESAFE_REPLY), { status: 200 }))
      const pending = client('typesafe-systemone', fetch).ask({ state: STATE, questions: QUESTIONS })
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(pending).resolves.toMatchObject({ model: 'jev-1.13.0' })
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails the whole request when an answer is malformed', async () => {
    const reply = { ...TYPESAFE_REPLY, answers: { ...TYPESAFE_REPLY.answers, next: { type: 'choice', choice: 'refund', probabilities: { refund: 0.8 } } } }
    await expect(client('typesafe-systemone', replying(reply)).ask({ state: STATE, questions: QUESTIONS })).rejects.toThrow('Jev request failed')
  })

  it('honours an abort signal', async () => {
    const fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
    }))
    const controller = new AbortController()
    const pending = client('typesafe-systemone', fetch).ask({ state: STATE, questions: QUESTIONS }, controller.signal)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    controller.abort(new Error('user stopped'))
    await expect(pending).rejects.toThrow('user stopped')
  })

  it('refuses a request over the documented budget before sending it', async () => {
    const request: DecisionRequest = { state: 'x'.repeat(4 * 33_000), questions: QUESTIONS }
    const fetch = replying(TYPESAFE_REPLY)
    await expect(client('typesafe-systemone', fetch).ask(request)).rejects.toThrow('Jev request over budget')
    expect(fetch).not.toHaveBeenCalled()
    // The same request fits a wire with a larger window.
    expect(() => assertWithinBudget(request, DECISION_LIMITS['google-decisions'])).not.toThrow()
  })
})

/** Ids no vendor key rule allows: the loop names a head after a preset's free-text key. */
const UNSAFE = { 'field for Title!': QUESTIONS.next, is_defect: QUESTIONS.is_defect } as const satisfies DecisionRequest['questions']

describe('openai-decisions', () => {
  it('maps questions to the Decisions array and answers back to the neutral shape', async () => {
    const fetch = replying({
      model: 'gpt-6-luna',
      answers: [
        { type: 'predicate', name: 'is_defect', probability: 0.95 },
        { type: 'choice', name: 'next', choice: 'open:12', confidence: 0.93, probabilities: [{ value: 'refund', probability: 0.03 }, { value: 'open:12', probability: 0.95 }, { value: 'none_of_these', probability: 0.02 }] },
      ],
      usage: { input_tokens: 42, output_tokens: 0, total_tokens: 42 },
    })
    const response = await client('openai-decisions', fetch).ask({ state: STATE, questions: QUESTIONS })
    const request = sent(fetch)
    expect(request.url).toBe('https://api.openai.com/v1/decisions')
    expect(request.headers.get('authorization')).toBe('Bearer secret')
    expect(request.body).toMatchObject({
      model: 'm-1',
      input: [{ role: 'user', content: [{ type: 'input_json', data: STATE }] }],
      questions: [
        { type: 'predicate', name: 'is_defect', instructions: 'Does `message` describe a hardware defect?' },
        {
          type: 'choice', name: 'next',
          instructions: '{"goal":"resolve","rules":"Choose only an offered option."}',
          choices: [
            { value: 'refund', description: 'Refund without return.' },
            { value: 'open:12', description: '{"element":"[12] Escalate","role":"button"}' },
            { value: 'none_of_these', description: '' },
          ],
        },
      ],
    })
    expect(readProbability(response.answers.is_defect)).toBe(0.95)
    expect(validateChoice(response.answers.next, CHOICE_OPTIONS)).toMatchObject({ choice: 'open:12' })
    expect(response.model).toBe('gpt-6-luna')
    expect(response.usage).toEqual({ input_tokens: 42, output_tokens: 0 })
  })

  it('sends free-text ids as q0, q1, … and returns answers under the caller\'s ids', async () => {
    const fetch = replying({
      answers: [
        { type: 'choice', name: 'q0', choice: 'refund', probabilities: [{ value: 'refund', probability: 0.9 }, { value: 'open:12', probability: 0.06 }, { value: 'none_of_these', probability: 0.04 }] },
        { type: 'predicate', name: 'q1', probability: 0.2 },
      ],
    })
    const response = await client('openai-decisions', fetch).ask({ state: STATE, questions: UNSAFE })
    expect(sent(fetch).body.questions.map((q: { name: string }) => q.name)).toEqual(['q0', 'q1'])
    expect(validateChoice(response.answers['field for Title!'], CHOICE_OPTIONS)).toMatchObject({ choice: 'refund' })
    expect(readProbability(response.answers.is_defect)).toBe(0.2)
  })

  it('fails the whole request when one question is refused', async () => {
    const fetch = replying({ answers: [{ type: 'predicate', name: 'is_defect', probability: 0.95 }, { type: 'refusal', name: 'next' }] })
    await expect(client('openai-decisions', fetch).ask({ state: STATE, questions: QUESTIONS })).rejects.toThrow('Jev request failed')
  })
})

describe('google-decisions', () => {
  it('sends text-only fields with the Google key header, under wire-safe ids', async () => {
    const fetch = replying({
      answers: {
        q0: { type: 'choice', choice: 'none_of_these', confidence: 0.76, probabilities: { none_of_these: 0.76, refund: 0.2, 'open:12': 0.04 } },
        q1: { type: 'noul', noul: 0.94, confidence: 0.94 },
      },
      usage: { total_input_tokens: 324, total_output_tokens: 0, total_tokens: 324 },
    })
    const response = await client('google-decisions', fetch, 'gemini-decision-1').ask({ state: STATE, questions: UNSAFE })
    const request = sent(fetch)
    expect(request.url).toBe('https://generativelanguage.googleapis.com/v1beta/decisions')
    expect(request.headers.get('x-goog-api-key')).toBe('secret')
    expect(request.body).toEqual({
      model: 'gemini-decision-1',
      input: [{ type: 'text', text: JSON.stringify(STATE) }],
      questions: {
        q0: {
          type: 'choice',
          instructions: '{"goal":"resolve","rules":"Choose only an offered option."}',
          criteria: { refund: 'Refund without return.', 'open:12': '{"element":"[12] Escalate","role":"button"}', none_of_these: '' },
        },
        q1: { type: 'noul', instructions: 'Does `message` describe a hardware defect?' },
      },
    })
    expect(validateChoice(response.answers['field for Title!'], CHOICE_OPTIONS)).toMatchObject({ choice: 'none_of_these' })
    expect(readProbability(response.answers.is_defect)).toBe(0.94)
    // The vendor reports no model; the requested id stands in.
    expect(response.model).toBe('gemini-decision-1')
    expect(response.usage).toEqual({ input_tokens: 324, output_tokens: 0 })
  })
})
