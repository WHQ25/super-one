import { describe, expect, it } from 'vitest'
import {
  BOT_HOME_RPC_METHODS,
  asBotHomeId,
  botHomeIdFor,
  isBotHomeId,
  isBotHomeRef,
  type BotHomeEntry,
  type BotHomeInteraction,
  type BotHomeRef,
  type BotInvocationRecord,
} from './bot-home'
import { methodCases } from './environment/capability-registry'
import { parseBotSpec, type BotSpec } from './bot'

interface HomeAuditTrace {
  dispatchedRequestIds: string[]
  visibleEntries: BotHomeEntry[]
  pendingInteractions: BotHomeInteraction[]
  invocations: BotInvocationRecord[]
}

function detectHomeAnomalies(trace: HomeAuditTrace): string[] {
  const issues: string[] = []
  const seenRequests = new Set<string>()
  for (const requestId of trace.dispatchedRequestIds) {
    if (seenRequests.has(requestId)) {
      issues.push(`duplicate_dispatch:${requestId}`)
    }
    seenRequests.add(requestId)
  }
  const hiddenInvocations = new Set(
    trace.invocations
      .filter((inv) => inv.kind === 'consultation' || inv.kind === 'review')
      .map((inv) => inv.invocationId),
  )
  for (const entry of trace.visibleEntries) {
    if (entry.invocationId && hiddenInvocations.has(entry.invocationId)) {
      issues.push(`hidden_worker_exposed:${entry.entryId}`)
    }
  }
  for (const interaction of trace.pendingInteractions) {
    const ownerExists = trace.invocations.some(
      (inv) =>
        (interaction.ownerKind === 'run' && inv.runId === interaction.ownerId)
        || (interaction.ownerKind === 'session' && inv.sessionRef?.sessionId === interaction.ownerId),
    )
    if (interaction.state === 'pending' && !ownerExists) {
      issues.push(`dropped_interaction:${interaction.questionId}`)
    }
  }
  return issues
}

describe('bot-home contracts and M0 baseline fixture', () => {
  it('distinguishes branded BotHomeId and BotHomeRef from session IDs', () => {
    const homeId = botHomeIdFor('bot-alpha')
    expect(isBotHomeId(homeId)).toBe(true)
    expect(isBotHomeId('session-123')).toBe(false)
    expect(isBotHomeId(asBotHomeId('bot-home:x'))).toBe(true)
    const ref: BotHomeRef = {
      kind: 'bot_home',
      botId: 'bot-alpha',
      homeId,
      environmentId: 'local',
      projectPath: '/bots/bot-alpha',
    }
    expect(isBotHomeRef(ref)).toBe(true)
    expect(isBotHomeRef({ kind: 'session', sessionId: 's1' })).toBe(false)
  })

  it('registers bot.home.* methods in capability registry independently of session ops', () => {
    for (const method of BOT_HOME_RPC_METHODS) {
      const cases = methodCases(method)
      expect(cases.length).toBeGreaterThan(0)
      const expectedScope = method === 'bot.home.open' || method === 'bot.home.attachment' || method === 'bot.home.read' || method === 'bot.home.subscribe'
        ? 'session:read'
        : 'session:operate'
      expect(cases[0]?.legacyScope).toBe(expectedScope)
    }
  })

  it('parses optional multi-runtime and budget fields in BotSpec while preserving single-runtime bots', () => {
    const spec: BotSpec = {
      version: 1,
      name: 'Analyst',
      description: 'Reports bot',
      runtime: { harnessId: 'claude', model: 'claude-sonnet-4-6' },
      runtimes: [
        { id: 'reasoning', label: 'Reasoning', harnessId: 'codex', model: 'gpt-5', enabled: true },
      ],
      budget: { maxCostUsd: 2.5, maxConcurrency: 3, requireKnownPricing: true },
      computer: { kind: 'host' },
    }
    expect(parseBotSpec(spec)).toEqual({ ok: true, value: spec })
  })

  it('identifies duplicate dispatch, hidden worker reply exposed to Home, and dropped interaction', () => {
    const homeId = botHomeIdFor('bot-1')
    const anomalies = detectHomeAnomalies({
      dispatchedRequestIds: ['req-1', 'req-1'],
      invocations: [
        {
          invocationId: 'inv-consult',
          homeId,
          botId: 'bot-1',
          taskId: 'task-1',
          kind: 'consultation',
          status: 'completed',
          createdAt: '2026-12-24T00:00:00Z',
          updatedAt: '2026-12-24T00:00:01Z',
        },
      ],
      visibleEntries: [
        {
          entryId: 'entry-leaked',
          homeId,
          botId: 'bot-1',
          position: 1,
          revision: 1,
          changeSeq: 1,
          authorKind: 'bot',
          authorId: 'bot-1',
          requestId: 'req-1',
          invocationId: 'inv-consult',
          status: 'completed',
          text: 'internal reasoning leaked',
          createdAt: '2026-12-24T00:00:01Z',
          updatedAt: '2026-12-24T00:00:01Z',
        },
      ],
      pendingInteractions: [
        {
          questionId: 'q-orphaned',
          homeId,
          botId: 'bot-1',
          ownerKind: 'run',
          ownerId: 'run-missing',
          ownerRevision: 1,
          replyTarget: 'run-missing',
          prompt: 'Which unit?',
          state: 'pending',
          createdAt: '2026-12-24T00:00:02Z',
        },
      ],
    })
    expect(anomalies).toEqual([
      'duplicate_dispatch:req-1',
      'hidden_worker_exposed:entry-leaked',
      'dropped_interaction:q-orphaned',
    ])
  })
})
