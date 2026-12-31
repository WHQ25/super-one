import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotSessionListItem } from '@superone/shared/bot-program'
import { runDatabaseMigrations } from '../db/database-migrations'
import { setBotKv } from '../db/db-bot-home'
import { sanitizeAttachmentMetadataForDecision } from './bot-home-attachments'
import { BotBehaviorsService } from './bot-behaviors-service'

interface IsolatedRoutingCase {
  id: string
  kind: 'rule' | 'decision'
  category: string
  seedKv?: Record<string, unknown>
  event: Record<string, unknown>
  expectedTarget: { kind: 'existing'; sessionId: string } | { kind: 'new' }
}

type InputProfile = 'title-only' | 'history+posts' | 'summary-only' | 'summary+posts'

const temps: string[] = []
afterEach(() => {
  while (temps.length > 0) {
    try {
      rmSync(temps.pop()!, { recursive: true, force: true })
    } catch { continue }
  }
})

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'this', 'that', 'from', 'did', 'use', 'yes', 'ahead', 'also', 'check'])

const FORBIDDEN_SENTINELS = [
  'SENTINEL_RAW_BASE64_BYTES_DO_NOT_LEAK',
  'SENTINEL_ABS_PATH',
  'SENTINEL_PRIVATE_INTERNAL_TRANSCRIPT',
]

function scoreContextAgainstChoices(context: string, choices: string[], query: string): string {
  const normalizedQuery = query.toLowerCase()
  const tokens = normalizedQuery.split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !STOPWORDS.has(t))
  if (tokens.length === 0) return 'new'

  const lines = context.split('\n')
  let bestChoice = 'new'
  let bestScore = 0
  for (const choice of choices) {
    if (!choice.startsWith('use:')) continue
    const sid = choice.slice('use:'.length)
    const relevantText = lines
      .filter((line) => line.includes(`id=${sid}`) || line.includes(`@${sid}`))
      .join('\n')
      .toLowerCase()
    if (!relevantText) continue
    let score = 0
    for (const token of tokens) {
      if (relevantText.includes(token)) score += 1
    }
    if (score > bestScore) {
      bestScore = score
      bestChoice = choice
    }
  }
  return bestScore > 0 ? bestChoice : 'new'
}

describe('M7 · Deterministic simulated routing rubric (isolated + sequential + privacy sentinels)', () => {
  it('separates rule vs decision cases, controls worker metadata, isolates per-case KV, verifies privacy sentinels, and advances state sequentially', async () => {
    const baseNow = Date.UTC(2026, 0, 1, 10, 5, 0)
    const baseSessions: BotSessionListItem[] = [
      {
        sessionId: 'sess-auth',
        botId: 'bot-eval',
        role: 'home',
        environmentId: 'local',
        title: 'Task 1',
        firstUserText: 'Propose a login refactor with OAuth PKCE vs Passkey options.',
        recentUserTexts: ['Propose a login refactor with OAuth PKCE vs Passkey options.'],
        summary: 'Login refactor comparing OAuth PKCE (option 1) and Passkey flow (option 2).',
        settled: false,
        busy: false,
        hasPendingInteractions: false,
        workerTitles: ['Auth Worker'],
        supportsFork: true,
        lastUserActivityAt: '2026-01-01T10:00:00.000Z',
        lastBackgroundActivityAt: '2026-01-01T10:04:00.000Z',
        createdAt: '2026-01-01T10:00:00.000Z',
      },
      {
        sessionId: 'sess-time',
        botId: 'bot-eval',
        role: 'home',
        environmentId: 'local',
        title: 'Quick Question',
        firstUserText: 'What time is it in Tokyo right now?',
        recentUserTexts: ['What time is it in Tokyo right now?'],
        summary: 'Quick timezone lookup for Tokyo.',
        settled: false,
        busy: false,
        hasPendingInteractions: false,
        workerTitles: [],
        supportsFork: true,
        lastUserActivityAt: '2026-01-01T10:02:00.000Z',
        lastBackgroundActivityAt: null,
        createdAt: '2026-01-01T10:02:00.000Z',
      },
      {
        sessionId: 'sess-mobile',
        botId: 'bot-eval',
        role: 'home',
        environmentId: 'local',
        title: 'App Update',
        firstUserText: 'Fix Expo WebView quote bridge on iOS mobile app.',
        recentUserTexts: ['Fix Expo WebView quote bridge on iOS mobile app.'],
        summary: 'Mobile iOS WebView quote bridge and document picker fix.',
        settled: false,
        busy: false,
        hasPendingInteractions: false,
        workerTitles: ['iOS Build Worker'],
        supportsFork: true,
        lastUserActivityAt: '2026-01-01T08:00:00.000Z',
        lastBackgroundActivityAt: null,
        createdAt: '2026-01-01T08:00:00.000Z',
      },
      {
        sessionId: 'sess-retired',
        botId: 'bot-eval',
        role: 'home',
        environmentId: 'local',
        title: 'Old Migration',
        firstUserText: 'Run SQLite schema migration v40.',
        recentUserTexts: ['Run SQLite schema migration v40.'],
        summary: 'Retired schema migration v40.',
        settled: true,
        settledAt: '2026-01-01T07:00:00.000Z',
        busy: false,
        hasPendingInteractions: false,
        workerTitles: [],
        supportsFork: true,
        lastUserActivityAt: '2026-01-01T06:00:00.000Z',
        lastBackgroundActivityAt: null,
        createdAt: '2026-01-01T06:00:00.000Z',
      },
    ]

    const homePosts = [
      {
        entryId: 'e-auth-plan',
        authorKind: 'bot',
        role: 'assistant',
        text: 'Login refactor options: Option 1 OAuth PKCE, Option 2 Passkey flow.',
        sourceRef: { sessionId: 'sess-auth', environmentId: 'local' },
        createdAt: '2026-01-01T10:01:00.000Z',
      },
      {
        entryId: 'e-time-ans',
        authorKind: 'bot',
        role: 'assistant',
        text: 'It is 19:02 in Tokyo.',
        sourceRef: { sessionId: 'sess-time', environmentId: 'local' },
        createdAt: '2026-01-01T10:02:30.000Z',
      },
      {
        entryId: 'e-mobile-ans',
        authorKind: 'bot',
        role: 'assistant',
        text: 'Expo WebView quote bridge updated for iOS.',
        sourceRef: { sessionId: 'sess-mobile', environmentId: 'local' },
        createdAt: '2026-01-01T08:05:00.000Z',
      },
      {
        entryId: 'e-auth-dup',
        authorKind: 'bot',
        role: 'assistant',
        text: 'Proceed with option 2?',
        sourceRef: { sessionId: 'sess-auth', environmentId: 'local' },
        createdAt: '2026-01-01T10:03:00.000Z',
      },
      {
        entryId: 'e-mobile-dup',
        authorKind: 'bot',
        role: 'assistant',
        text: 'Proceed with option 2?',
        sourceRef: { sessionId: 'sess-mobile', environmentId: 'local' },
        createdAt: '2026-01-01T08:06:00.000Z',
      },
    ]

    const sanitizedPhotoWithSentinels = sanitizeAttachmentMetadataForDecision([
      {
        id: 'a1',
        refId: 'r1',
        name: 'shot.png',
        mimeType: 'image/png',
        kind: 'image',
        size: 512,
        path: '/Users/secret/SENTINEL_ABS_PATH/shot.png',
        previewUrl: 'data:image/png;base64,SENTINEL_RAW_BASE64_BYTES_DO_NOT_LEAK',
      },
    ])

    const cases: IsolatedRoutingCase[] = [
      {
        id: 'aba-running-worker',
        kind: 'decision',
        category: 'A->B->A',
        seedKv: {
          'router.lastAcceptedSessionId': 'sess-time',
          'router.lastAcceptedAt': '2026-01-01T10:02:30.000Z',
          'router.primaryTaskSessionId': 'sess-auth',
        },
        event: {
          type: 'message_received',
          requestId: 'c1',
          entryId: 'ec1',
          text: 'Go ahead with the Passkey login refactor option.',
          attachments: sanitizedPhotoWithSentinels,
          occurredAt: new Date(baseNow).toISOString(),
          source: 'user',
        },
        expectedTarget: { kind: 'existing', sessionId: 'sess-auth' },
      },
      {
        id: 'short-confirmation-quote',
        kind: 'rule',
        category: 'eligible-quote',
        event: {
          type: 'message_received',
          requestId: 'c2',
          entryId: 'ec2',
          text: 'Yes, do option 2',
          replyToEntryId: 'e-auth-plan',
          quote: { replyToEntryId: 'e-auth-plan', sessionId: 'sess-auth', sessionEligibility: 'eligible', excerpt: 'Option 2 Passkey flow.' },
          occurredAt: new Date(baseNow).toISOString(),
          source: 'user',
        },
        expectedTarget: { kind: 'existing', sessionId: 'sess-auth' },
      },
      {
        id: 'identical-quote-disambig-mobile',
        kind: 'rule',
        category: 'identical-quote',
        event: {
          type: 'message_received',
          requestId: 'c3',
          entryId: 'ec3',
          text: 'Yes proceed',
          replyToEntryId: 'e-mobile-dup',
          quote: { replyToEntryId: 'e-mobile-dup', sessionId: 'sess-mobile', sessionEligibility: 'eligible', excerpt: 'Proceed with option 2?' },
          occurredAt: new Date(baseNow).toISOString(),
          source: 'user',
        },
        expectedTarget: { kind: 'existing', sessionId: 'sess-mobile' },
      },
      {
        id: 'similar-project-mobile-gap',
        kind: 'decision',
        category: 'long-gap-similar',
        event: {
          type: 'message_received',
          requestId: 'c4',
          entryId: 'ec4',
          text: 'Also check the iOS Expo WebView quote bridge.',
          occurredAt: new Date(baseNow).toISOString(),
          source: 'user',
        },
        expectedTarget: { kind: 'existing', sessionId: 'sess-mobile' },
      },
      {
        id: 'concurrent-worker-auth',
        kind: 'decision',
        category: 'worker-followup',
        event: {
          type: 'message_received',
          requestId: 'c5',
          entryId: 'ec5',
          text: 'Did Auth Worker finish the OAuth PKCE tests?',
          occurredAt: new Date(baseNow).toISOString(),
          source: 'user',
        },
        expectedTarget: { kind: 'existing', sessionId: 'sess-auth' },
      },
      {
        id: 'settled-quote-new-session',
        kind: 'rule',
        category: 'settled-quote',
        event: {
          type: 'message_received',
          requestId: 'c6',
          entryId: 'ec6',
          text: 'Revisit the v40 schema migration',
          replyToEntryId: 'e-old-mig',
          quote: { replyToEntryId: 'e-old-mig', sessionId: 'sess-retired', sessionEligibility: 'settled', excerpt: 'Migration v40' },
          occurredAt: new Date(baseNow).toISOString(),
          source: 'user',
        },
        expectedTarget: { kind: 'new' },
      },
      {
        id: 'recent-image-only-continuity',
        kind: 'rule',
        category: 'image-only-recent',
        seedKv: {
          'router.lastAcceptedSessionId': 'sess-auth',
          'router.lastAcceptedAt': '2026-01-01T10:04:00.000Z',
          'router.primaryTaskSessionId': 'sess-auth',
        },
        event: {
          type: 'message_received',
          requestId: 'c7',
          entryId: 'ec7',
          text: '',
          attachments: sanitizedPhotoWithSentinels,
          occurredAt: new Date(baseNow).toISOString(),
          source: 'user',
        },
        expectedTarget: { kind: 'existing', sessionId: 'sess-auth' },
      },
      {
        id: 'delayed-unrelated-image-only',
        kind: 'decision',
        category: 'image-only-delayed',
        seedKv: {
          'router.lastAcceptedSessionId': 'sess-auth',
          'router.lastAcceptedAt': '2026-01-01T07:00:00.000Z',
          'router.primaryTaskSessionId': 'sess-auth',
        },
        event: {
          type: 'message_received',
          requestId: 'c7b',
          entryId: 'ec7b',
          text: '',
          attachments: sanitizeAttachmentMetadataForDecision([
            { id: 'a2', refId: 'r2', name: 'receipt.jpg', mimeType: 'image/jpeg', kind: 'image', size: 2048 },
          ]),
          occurredAt: new Date(Date.UTC(2026, 0, 1, 13, 0, 0)).toISOString(),
          source: 'user',
        },
        expectedTarget: { kind: 'new' },
      },
      {
        id: 'explicit-new-command',
        kind: 'rule',
        category: 'explicit-new',
        event: {
          type: 'message_received',
          requestId: 'c8',
          entryId: 'ec8',
          text: '/new Plan Q3 roadmap',
          occurredAt: new Date(baseNow).toISOString(),
          source: 'user',
        },
        expectedTarget: { kind: 'new' },
      },
      {
        id: 'unrelated-topic-new',
        kind: 'decision',
        category: 'unrelated-new',
        event: {
          type: 'message_received',
          requestId: 'c9',
          entryId: 'ec9',
          text: 'Draft a Kubernetes ingress policy for billing.',
          occurredAt: new Date(baseNow).toISOString(),
          source: 'user',
        },
        expectedTarget: { kind: 'new' },
      },
      {
        id: 'timezone-followup',
        kind: 'decision',
        category: 'recent-followup',
        event: {
          type: 'message_received',
          requestId: 'c10',
          entryId: 'ec10',
          text: 'Is Tokyo ahead of UTC by 9 hours?',
          occurredAt: new Date(baseNow).toISOString(),
          source: 'user',
        },
        expectedTarget: { kind: 'existing', sessionId: 'sess-time' },
      },
    ]

    const dirRoot = mkdtempSync(join(tmpdir(), 'superone-m7-eval-ws-'))
    temps.push(dirRoot)
    const homePath = join(dirRoot, 'home')
    mkdirSync(homePath, { recursive: true })

    const runProfile = async (profile: InputProfile) => {
      const sessionsForProfile = baseSessions.map((s) => {
        if (profile === 'title-only') {
          return { ...s, firstUserText: undefined, recentUserTexts: undefined, summary: undefined }
        }
        if (profile === 'summary-only') {
          return { ...s, firstUserText: undefined, recentUserTexts: undefined }
        }
        if (profile === 'summary+posts') {
          return { ...s, firstUserText: undefined, recentUserTexts: undefined }
        }
        return { ...s, summary: undefined }
      })
      const postsForProfile = profile === 'history+posts' || profile === 'summary+posts' ? homePosts : []

      let ruleCorrect = 0
      let ruleTotal = 0
      let decisionCorrect = 0
      let decisionTotal = 0
      let decisionCalls = 0
      let totalContextChars = 0
      const started = Date.now()

      for (const c of cases) {
        const db = new Database(':memory:')
        runDatabaseMigrations(db)
        if (c.seedKv) {
          for (const [k, v] of Object.entries(c.seedKv)) {
            setBotKv(db, 'bot-eval', k, v)
          }
        }
        let lastTarget: { kind: string; sessionId?: string } | null = null
        let caseDecisionCalls = 0
        const service = new BotBehaviorsService({
          db: () => db,
          resolveBot: () => ({
            botId: 'bot-eval',
            homePath,
            reviewEnabled: false,
            spec: { version: 1, name: 'EvalBot', description: '', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } },
          }),
          sessionsList: () => sessionsForProfile.map((session) => ({
            ...session,
            privateScratch: 'SENTINEL_PRIVATE_INTERNAL_TRANSCRIPT',
          })),
          homeRead: () => ({ entries: postsForProfile }),
          decisionChoose: async (_bot, input) => {
            decisionCalls += 1
            caseDecisionCalls += 1
            const ctx = input.context ?? ''
            totalContextChars += ctx.length
            expect(ctx.length).toBeLessThanOrEqual(14000)
            for (const sentinel of FORBIDDEN_SENTINELS) {
              expect(ctx).not.toContain(sentinel)
            }
            const choice = scoreContextAgainstChoices(ctx, input.choices, String(c.event.text ?? ''))
            return { choice, unresolved: false }
          },
          sessionsSend: async ({ payload }) => {
            lastTarget = payload.target
            const sid = payload.target.kind === 'existing' ? payload.target.sessionId : `new-${c.id}`
            return {
              accepted: true,
              sessionRef: { environmentId: 'local', sessionId: sid },
              targetKind: payload.target.kind,
              invocationId: `inv-${c.id}`,
              requestId: c.id,
            }
          },
        })
        await service.ensureWorkspace(homePath)
        await service.executePipeline('bot-eval', 'message_received', c.event)
        db.close()

        const matched = c.expectedTarget.kind === 'new'
          ? lastTarget?.kind === 'new'
          : lastTarget?.kind === 'existing' && lastTarget?.sessionId === c.expectedTarget.sessionId

        if (c.kind === 'rule') {
          ruleTotal += 1
          expect(caseDecisionCalls).toBe(0)
          if (matched) ruleCorrect += 1
        } else {
          decisionTotal += 1
          expect(caseDecisionCalls).toBe(1)
          if (matched) decisionCorrect += 1
        }
      }

      return {
        profile,
        ruleCorrect,
        ruleTotal,
        decisionCorrect,
        decisionTotal,
        decisionCalls,
        avgContextChars: decisionCalls > 0 ? Math.round(totalContextChars / decisionCalls) : 0,
        elapsedMs: Date.now() - started,
      }
    }

    const titleOnly = await runProfile('title-only')
    const historyPosts = await runProfile('history+posts')
    const summaryOnly = await runProfile('summary-only')
    const summaryPosts = await runProfile('summary+posts')

    expect(titleOnly.ruleCorrect).toBe(titleOnly.ruleTotal)
    expect(historyPosts.ruleCorrect).toBe(historyPosts.ruleTotal)
    expect(summaryOnly.ruleCorrect).toBe(summaryOnly.ruleTotal)
    expect(summaryPosts.ruleCorrect).toBe(summaryPosts.ruleTotal)

    expect(historyPosts.decisionCorrect).toBe(historyPosts.decisionTotal)
    expect(summaryOnly.decisionCorrect).toBe(summaryOnly.decisionTotal)
    expect(summaryPosts.decisionCorrect).toBe(summaryPosts.decisionTotal)
    expect(historyPosts.decisionCorrect).toBeGreaterThan(titleOnly.decisionCorrect)

    const seqDb = new Database(':memory:')
    runDatabaseMigrations(seqDb)
    const seqSessions: BotSessionListItem[] = [baseSessions[0]!]
    const seqTimeline: Array<Record<string, unknown>> = [homePosts[0]!]
    const seqDispatched: Array<{ target: unknown; assignedSessionId: string }> = []
    let seqNow = Date.UTC(2026, 0, 1, 11, 0, 0)

    const seqService = new BotBehaviorsService({
      db: () => seqDb,
      resolveBot: () => ({
        botId: 'bot-eval',
        homePath,
        reviewEnabled: false,
        spec: { version: 1, name: 'EvalBot', description: '', runtime: { harnessId: 'claude' }, computer: { kind: 'host' } },
      }),
      sessionsList: () => seqSessions,
      homeRead: () => ({ entries: seqTimeline as never }),
      decisionChoose: async (_bot, input) => {
        const ctx = input.context ?? ''
        for (const sentinel of FORBIDDEN_SENTINELS) expect(ctx).not.toContain(sentinel)
        return { choice: scoreContextAgainstChoices(ctx, input.choices, ''), unresolved: false }
      },
      sessionsSend: async ({ payload }) => {
        const sid = payload.target.kind === 'fork'
          ? 'sess-fork-c'
          : payload.target.kind === 'existing'
            ? payload.target.sessionId
            : `sess-new-${seqDispatched.length + 1}`
        if (!seqSessions.some((s) => s.sessionId === sid)) {
          seqSessions.push({
            sessionId: sid,
            botId: 'bot-eval',
            role: 'home',
            environmentId: 'local',
            title: sid,
            settled: false,
            busy: false,
            hasPendingInteractions: false,
            workerTitles: [],
            supportsFork: true,
            lastUserActivityAt: new Date(seqNow).toISOString(),
            lastBackgroundActivityAt: null,
            createdAt: new Date(seqNow).toISOString(),
          })
        }
        seqDispatched.push({ target: payload.target, assignedSessionId: sid })
        setBotKv(seqDb, 'bot-eval', 'router.lastAcceptedSessionId', sid)
        setBotKv(seqDb, 'bot-eval', 'router.lastAcceptedAt', new Date(seqNow).toISOString())
        if (payload.target.kind !== 'fork') {
          setBotKv(seqDb, 'bot-eval', 'router.primaryTaskSessionId', sid)
        }
        return {
          accepted: true,
          sessionRef: { environmentId: 'local', sessionId: sid },
          targetKind: payload.target.kind,
          invocationId: `inv-seq-${seqDispatched.length}`,
          requestId: `req-seq-${seqDispatched.length}`,
        }
      },
    })
    await seqService.ensureWorkspace(homePath)

    await seqService.executePipeline('bot-eval', 'message_received', {
      type: 'message_received',
      requestId: 'seq-1',
      entryId: 'e-seq-1',
      text: 'Let us fork a separate discussion on OAuth errors',
      replyToEntryId: 'e-auth-plan',
      quote: { replyToEntryId: 'e-auth-plan', sessionId: 'sess-auth', sessionEligibility: 'eligible', excerpt: 'Option 1' },
      occurredAt: new Date(seqNow).toISOString(),
      source: 'user',
    })
    expect(seqDispatched.at(-1)).toEqual({ target: { kind: 'fork', sourceSessionId: 'sess-auth' }, assignedSessionId: 'sess-fork-c' })

    seqTimeline.push({
      entryId: 'e-fork-c-ask',
      authorKind: 'bot',
      role: 'assistant',
      text: 'Please upload the screenshot.',
      sourceRef: { sessionId: 'sess-fork-c', environmentId: 'local' },
      createdAt: new Date(seqNow + 5000).toISOString(),
    })
    setBotKv(seqDb, 'bot-eval', 'router.lastAcceptedAt', new Date(seqNow).toISOString())

    await seqService.executePipeline('bot-eval', 'message_received', {
      type: 'message_received',
      requestId: 'seq-2',
      entryId: 'e-seq-2',
      text: '',
      attachments: sanitizedPhotoWithSentinels,
      occurredAt: new Date(seqNow + 10000).toISOString(),
      source: 'user',
    })
    expect(seqDispatched.at(-1)).toEqual({ target: { kind: 'existing', sessionId: 'sess-fork-c' }, assignedSessionId: 'sess-fork-c' })

    seqNow += 2 * 60 * 60 * 1000
    await seqService.executePipeline('bot-eval', 'message_received', {
      type: 'message_received',
      requestId: 'seq-3',
      entryId: 'e-seq-3',
      text: '',
      attachments: sanitizeAttachmentMetadataForDecision([
        { id: 'a3', refId: 'r3', name: 'unrelated-invoice.png', mimeType: 'image/png', kind: 'image', size: 1024 },
      ]),
      occurredAt: new Date(seqNow).toISOString(),
      source: 'user',
    })
    expect(seqDispatched.at(-1)?.target).toEqual({ kind: 'new' })
    seqDb.close()
  }, 45000)
})
