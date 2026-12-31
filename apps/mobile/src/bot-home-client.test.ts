import { describe, expect, it, vi } from 'vitest'
import { botHomeIdFor, type BotHomeEntry, type BotHomeInteraction } from '@superone/shared/bot-home'
import { MobileBotHomeClient } from './bot-home-client'

describe('MobileBotHomeClient (M8 phone convergence, reconnect, cross-device reply, capability negotiation)', () => {
  const homeId = botHomeIdFor('bot-1')

  it('converges after reconnect including missed edits to older entries, deduplicates retries, and settles interaction once', async () => {
    let seq = 2
    const entries: BotHomeEntry[] = [
      {
        entryId: 'e1',
        homeId,
        botId: 'bot-1',
        position: 1,
        revision: 1,
        changeSeq: 1,
        authorKind: 'user',
        authorId: 'desktop:owner',
        requestId: 'r1',
        status: 'completed',
        text: 'initial prompt',
        createdAt: '2026-12-24T00:00:00Z',
        updatedAt: '2026-12-24T00:00:00Z',
      },
      {
        entryId: 'e2',
        homeId,
        botId: 'bot-1',
        position: 2,
        revision: 1,
        changeSeq: 2,
        authorKind: 'bot',
        authorId: 'bot-1',
        requestId: 'r1',
        status: 'streaming',
        text: 'partial',
        createdAt: '2026-12-24T00:00:01Z',
        updatedAt: '2026-12-24T00:00:01Z',
      },
    ]
    const interaction: BotHomeInteraction = {
      questionId: 'q1',
      homeId,
      botId: 'bot-1',
      ownerKind: 'run',
      ownerId: 'run-1',
      ownerRevision: 1,
      replyTarget: 'run-1',
      prompt: 'Approve?',
      options: ['yes', 'no'],
      state: 'pending',
      createdAt: '2026-12-24T00:00:01Z',
    }
    const changes: Array<{ changeSeq: number; homeId: typeof homeId; botId: string; kind: 'entry_upsert'; entry: BotHomeEntry; timestamp: string }> = []
    const sent = new Map<string, BotHomeEntry>()

    const client = {
      rpc: async (method: string, params: Record<string, unknown>) => {
        if (method === 'environment.descriptor') {
          return {
            capabilities: {
              methods: ['bot.home.open', 'bot.home.read', 'bot.home.subscribe', 'bot.home.send', 'bot.home.reply', 'bot.home.markRead', 'bot.home.cancel'],
            },
          }
        }
        if (method === 'bot.home.open') {
          return {
            home: { kind: 'bot_home', botId: 'bot-1', homeId, environmentId: 'local', projectPath: '/bots/bot-1' },
            activeRevision: 'rev-1',
            lastWorkingRevision: 'rev-1',
            latestChangeSeq: seq,
            unreadCount: 1,
            readPosition: 0,
            previewText: 'partial',
            pendingInteractions: interaction.state === 'pending' ? [interaction] : [],
            activeTasks: [],
          }
        }
        if (method === 'bot.home.read') {
          return {
            home: { kind: 'bot_home', botId: 'bot-1', homeId, environmentId: 'local', projectPath: '/bots/bot-1' },
            entries: [...entries],
            hasMore: false,
            nextBeforePosition: null,
            snapshotChangeSeq: seq,
            tasks: [],
            pendingInteractions: interaction.state === 'pending' ? [interaction] : [],
          }
        }
        if (method === 'bot.home.subscribe') {
          const after = Number(params.afterChangeSeq ?? 0)
          return {
            homeId,
            events: changes.filter((c) => c.changeSeq > after),
            latestChangeSeq: seq,
            resyncRequired: false,
          }
        }
        if (method === 'bot.home.send') {
          const cid = String(params.clientMessageId)
          const existing = sent.get(cid)
          if (existing) {
            return { accepted: true, deduplicated: true, request: { requestId: 'req-p1' }, entry: existing, task: { taskId: 't-p1', status: 'open' }, invocation: { invocationId: 'inv-p1' } }
          }
          seq += 1
          const created: BotHomeEntry = {
            entryId: 'e3',
            homeId,
            botId: 'bot-1',
            position: 3,
            revision: 1,
            changeSeq: seq,
            authorKind: 'user',
            authorId: 'phone:1',
            requestId: 'req-p1',
            status: 'completed',
            text: String(params.text),
            createdAt: '2026-12-24T00:00:05Z',
            updatedAt: '2026-12-24T00:00:05Z',
          }
          sent.set(cid, created)
          entries.push(created)
          return { accepted: true, deduplicated: false, request: { requestId: 'req-p1' }, entry: created, task: { taskId: 't-p1', status: 'open' }, invocation: { invocationId: 'inv-p1' } }
        }
        if (method === 'bot.home.reply') {
          if (interaction.state !== 'pending') throw new Error('already_settled')
          interaction.state = 'answered'
          interaction.answer = params.answer
          return { settled: true, interaction: { ...interaction } }
        }
        if (method === 'bot.home.markRead') {
          return { ok: true }
        }
        throw new Error(`unexpected ${method}`)
      },
    }

    const mobile = new MobileBotHomeClient(client as never)
    const loaded = await mobile.openAndLoad('bot-1')
    expect(loaded.supported).toBe(true)
    expect(mobile.stateFor('bot-1').entries.map((e) => e.text)).toEqual(['initial prompt', 'partial'])

    const firstSend = await mobile.send('bot-1', 'from phone', { clientMessageId: 'cid-retry' })
    const dupSend = await mobile.send('bot-1', 'from phone', { clientMessageId: 'cid-retry' })
    expect(firstSend.deduplicated).toBe(false)
    expect(dupSend.deduplicated).toBe(true)
    expect(mobile.stateFor('bot-1').entries).toHaveLength(3)

    seq += 1
    const editedOlderEntry: BotHomeEntry = {
      ...entries[1]!,
      revision: 2,
      changeSeq: seq,
      status: 'completed',
      text: 'completed desktop stream',
    }
    entries[1] = editedOlderEntry
    changes.push({ changeSeq: seq, homeId, botId: 'bot-1', kind: 'entry_upsert', entry: editedOlderEntry, timestamp: '2026-12-24T00:00:09Z' })

    const catchUp = await mobile.catchUp('bot-1')
    expect(catchUp).toEqual({ resynced: false, applied: 1 })
    expect(mobile.stateFor('bot-1').entries[1]?.text).toBe('completed desktop stream')

    const replied = await mobile.reply('bot-1', { questionId: 'q1', expectedRevision: 1, answer: 'yes' })
    expect(replied.settled).toBe(true)
    expect(mobile.stateFor('bot-1').pendingInteractions).toHaveLength(0)
    await expect(mobile.reply('bot-1', { questionId: 'q1', expectedRevision: 1, answer: 'no' })).rejects.toThrow(/already_settled/)
  })

  it('negotiates gracefully when connected to an older host without bot.home.open', async () => {
    const oldHost = {
      rpc: async (method: string) => {
        if (method === 'environment.descriptor') {
          return { capabilities: { methods: ['bots.list', 'bots.openHome'] } }
        }
        throw new Error(`unexpected ${method}`)
      },
    }
    const mobile = new MobileBotHomeClient(oldHost as never)
    const res = await mobile.openAndLoad('bot-1')
    expect(res.supported).toBe(false)
  })

  it('routes ChatRuntime Bot Home open, send, reconnect catch-up, reply and cancel through bot.home.* even when legacySessionId exists', async () => {
    const { ChatRuntime } = await import('./runtime')
    let seq = 1
    const entries: BotHomeEntry[] = [
      {
        entryId: 'legacy-e1',
        homeId,
        botId: 'bot-1',
        position: 1,
        revision: 1,
        changeSeq: 1,
        authorKind: 'bot',
        authorId: 'bot-1',
        requestId: null,
        status: 'completed',
        text: 'migrated history',
        createdAt: '2026-12-24T00:00:00Z',
        updatedAt: '2026-12-24T00:00:00Z',
      },
    ]
    const pending: BotHomeInteraction[] = [
      {
        questionId: 'perm-home-1',
        homeId,
        botId: 'bot-1',
        ownerKind: 'session',
        ownerId: 'sess-1',
        ownerRevision: 1,
        replyTarget: 'sess-1',
        interactionKind: 'permission',
        toolName: 'Bash',
        prompt: 'Allow deploy?',
        options: ['allow', 'deny'],
        state: 'pending',
        createdAt: '2026-12-24T00:00:01Z',
      },
      {
        questionId: 'plan-home-1',
        homeId,
        botId: 'bot-1',
        ownerKind: 'session',
        ownerId: 'sess-1',
        ownerRevision: 1,
        replyTarget: 'sess-1',
        interactionKind: 'plan_approval',
        prompt: 'Approve migration plan?',
        options: ['approve', 'reject'],
        state: 'pending',
        createdAt: '2026-12-24T00:00:01Z',
      },
      {
        questionId: 'q-home-1',
        homeId,
        botId: 'bot-1',
        ownerKind: 'session',
        ownerId: 'sess-1',
        ownerRevision: 1,
        replyTarget: 'sess-1',
        interactionKind: 'question',
        prompt: 'Pick target?\nRun smoke?',
        questions: [
          { question: 'Pick target?', header: 'Target', options: [{ label: 'staging' }, { label: 'prod' }] },
          { question: 'Run smoke?', header: 'Smoke', options: [{ label: 'yes' }, { label: 'no' }] },
        ],
        state: 'pending',
        createdAt: '2026-12-24T00:00:01Z',
      },
    ]
    const replyPayloads: Array<{ questionId: string; answer: unknown }> = []
    const changes: Array<{ changeSeq: number; homeId: typeof homeId; botId: string; kind: 'entry_upsert'; entry: BotHomeEntry; timestamp: string }> = []
    const rpcCalls: string[] = []
    const controlledCalls: string[] = []

    const fakeRelay = {
      environmentId: 'local',
      rpc: async (method: string, params: Record<string, unknown>) => {
        rpcCalls.push(method)
        if (method === 'environment.descriptor') {
          return {
            capabilities: {
              methods: ['bot.home.open', 'bot.home.read', 'bot.home.subscribe', 'bot.home.send', 'bot.home.reply', 'bot.home.cancel', 'bot.home.markRead'],
            },
          }
        }
        if (method === 'bot.home.open') {
          return {
            home: { kind: 'bot_home', botId: 'bot-1', homeId, environmentId: 'local', projectPath: '/bots/bot-1' },
            activeRevision: 'rev-1',
            lastWorkingRevision: 'rev-1',
            latestChangeSeq: seq,
            unreadCount: 0,
            readPosition: 0,
            previewText: 'migrated history',
            pendingInteractions: pending.filter((p) => p.state === 'pending'),
            activeTasks: [],
            legacySessionId: 'legacy-session-should-not-bypass-router',
          }
        }
        if (method === 'bot.home.read') {
          return {
            home: { kind: 'bot_home', botId: 'bot-1', homeId, environmentId: 'local', projectPath: '/bots/bot-1' },
            entries: [...entries],
            hasMore: false,
            nextBeforePosition: null,
            snapshotChangeSeq: seq,
            tasks: [],
            pendingInteractions: pending.filter((p) => p.state === 'pending'),
          }
        }
        if (method === 'bot.home.send') {
          seq += 1
          const userEntry: BotHomeEntry = {
            entryId: 'e-user-2',
            homeId,
            botId: 'bot-1',
            position: 2,
            revision: 1,
            changeSeq: seq,
            authorKind: 'user',
            authorId: 'phone:1',
            requestId: 'req-2',
            status: 'completed',
            text: String(params.text),
            createdAt: '2026-12-24T00:00:02Z',
            updatedAt: '2026-12-24T00:00:02Z',
          }
          entries.push(userEntry)
          seq += 1
          const botReply: BotHomeEntry = {
            entryId: 'e-bot-3',
            homeId,
            botId: 'bot-1',
            position: 3,
            revision: 1,
            changeSeq: seq,
            authorKind: 'bot',
            authorId: 'bot-1',
            requestId: 'req-2',
            status: 'completed',
            text: 'router reply text',
            createdAt: '2026-12-24T00:00:03Z',
            updatedAt: '2026-12-24T00:00:03Z',
          }
          entries.push(botReply)
          changes.push({ changeSeq: seq, homeId, botId: 'bot-1', kind: 'entry_upsert', entry: botReply, timestamp: botReply.createdAt })
          return { accepted: true, deduplicated: false, request: { requestId: 'req-2' }, entry: userEntry, task: { taskId: 'task-2', status: 'open' }, invocation: { invocationId: 'inv-2' } }
        }
        if (method === 'bot.home.subscribe') {
          const after = Number(params.afterChangeSeq ?? 0)
          return { homeId, events: changes.filter((c) => c.changeSeq > after), latestChangeSeq: seq, resyncRequired: false }
        }
        if (method === 'bot.home.reply') {
          const q = pending.find((p) => p.questionId === params.questionId)!
          replyPayloads.push({ questionId: q.questionId, answer: params.answer })
          q.state = 'answered'
          q.answer = params.answer
          return { settled: true, interaction: { ...q } }
        }
        if (method === 'bot.home.cancel') {
          return { cancelledInvocationIds: ['inv-2'], cancelledRunIds: [], cancelledTaskIds: ['task-2'], cancelledInteractionIds: [] }
        }
        if (method === 'bot.home.markRead') return { ok: true }
        throw new Error(`unexpected ${method}`)
      },
      controlledRpc: async (_ref: unknown, method: string) => {
        controlledCalls.push(method)
        return {}
      },
    }

    const runtime = new ChatRuntime(fakeRelay as never, () => {})
    try {
      await runtime.open('/bots/bot-1', homeId)
      expect(runtime.messages.map((m) => (m.content[0] as { text?: string })?.text)).toEqual(['migrated history'])
      expect(runtime.session.pendingPermissions).toHaveLength(1)
      expect(runtime.session.pendingPermissions[0]?.requestId).toBe('perm-home-1')
      expect(runtime.session.pendingPlanApproval?.requestId).toBe('plan-home-1')
      expect(runtime.session.pendingQuestion?.requestId).toBe('q-home-1')
      expect(runtime.session.pendingQuestion?.questions).toHaveLength(2)

      runtime.send('hello via mobile router')
      await new Promise((r) => setTimeout(r, 30))
      await runtime.syncBotHome()
      expect(controlledCalls).toEqual([])
      expect(rpcCalls).toContain('bot.home.send')
      expect(runtime.messages.map((m) => (m.content[0] as { text?: string })?.text)).toContain('router reply text')

      seq += 1
      const revisedReply: BotHomeEntry = { ...entries[2]!, revision: 2, changeSeq: seq, text: 'revised after reconnect' }
      entries[2] = revisedReply
      changes.push({ changeSeq: seq, homeId, botId: 'bot-1', kind: 'entry_upsert', entry: revisedReply, timestamp: '2026-12-24T00:00:10Z' })
      await runtime.reopen()
      expect(runtime.messages.map((m) => (m.content[0] as { text?: string })?.text)).toContain('revised after reconnect')

      await runtime.respondPermission('perm-home-1', true)
      await runtime.respondPlan('plan-home-1', true, 'looks good')
      await runtime.answerQuestion('q-home-1', { 'Pick target?': 'staging', 'Run smoke?': 'yes' })
      expect(replyPayloads).toEqual([
        { questionId: 'perm-home-1', answer: 'allow' },
        { questionId: 'plan-home-1', answer: { approved: true, feedback: 'looks good' } },
        { questionId: 'q-home-1', answer: { 'Pick target?': 'staging', 'Run smoke?': 'yes' } },
      ])
      expect(runtime.session.pendingPermissions).toHaveLength(0)
      expect(runtime.session.pendingPlanApproval).toBeNull()
      expect(runtime.session.pendingQuestion).toBeNull()

      await runtime.interrupt()
      expect(rpcCalls).toContain('bot.home.cancel')
      expect(controlledCalls).toEqual([])
    } finally {
      runtime.dispose()
    }
  })

  it('P0-4: paginates past 200 changes without skipping revision 201 and never jumps cursor on non-contiguous send', async () => {
    const allChanges = Array.from({ length: 201 }, (_, idx) => {
      const n = idx + 1
      const entry: BotHomeEntry = {
        entryId: 'e-stream',
        homeId,
        botId: 'bot-1',
        position: 1,
        revision: n,
        changeSeq: n,
        authorKind: 'bot',
        authorId: 'bot-1',
        requestId: 'r-stream',
        status: n === 201 ? 'completed' : 'streaming',
        text: n === 201 ? 'final revision 201' : `chunk-${n}`,
        createdAt: '2026-12-24T00:00:00Z',
        updatedAt: '2026-12-24T00:00:01Z',
      }
      return { changeSeq: n, homeId, botId: 'bot-1', kind: 'entry_upsert' as const, entry, timestamp: '2026-12-24T00:00:01Z' }
    })

    const pagedClient = {
      rpc: async (method: string, params: Record<string, unknown>) => {
        if (method === 'bot.home.subscribe') {
          const after = Number(params.afterChangeSeq ?? 0)
          const slice = allChanges.filter((c) => c.changeSeq > after).slice(0, 200)
          const maxSeq = allChanges.at(-1)!.changeSeq
          return {
            homeId,
            events: slice,
            latestChangeSeq: maxSeq,
            hasMore: (slice.at(-1)?.changeSeq ?? after) < maxSeq,
            resyncRequired: false,
          }
        }
        if (method === 'bot.home.send') {
          const missedOtherDevice: BotHomeEntry = {
            entryId: 'e-other',
            homeId,
            botId: 'bot-1',
            position: 2,
            revision: 1,
            changeSeq: 202,
            authorKind: 'bot',
            authorId: 'bot-1',
            requestId: 'r-other',
            status: 'completed',
            text: 'from desktop before phone send',
            createdAt: '2026-12-24T00:00:02Z',
            updatedAt: '2026-12-24T00:00:02Z',
          }
          allChanges.push({ changeSeq: 202, homeId, botId: 'bot-1', kind: 'entry_upsert', entry: missedOtherDevice, timestamp: '2026-12-24T00:00:02Z' })
          const phoneEntry: BotHomeEntry = {
            entryId: 'e-phone',
            homeId,
            botId: 'bot-1',
            position: 3,
            revision: 1,
            changeSeq: 203,
            authorKind: 'user',
            authorId: 'phone:1',
            requestId: 'r-phone',
            status: 'completed',
            text: String(params.text),
            createdAt: '2026-12-24T00:00:03Z',
            updatedAt: '2026-12-24T00:00:03Z',
          }
          allChanges.push({ changeSeq: 203, homeId, botId: 'bot-1', kind: 'entry_upsert', entry: phoneEntry, timestamp: '2026-12-24T00:00:03Z' })
          return { accepted: true, deduplicated: false, request: { requestId: 'r-phone' }, entry: phoneEntry, task: { taskId: 't-phone', status: 'open' }, invocation: { invocationId: 'inv-phone' } }
        }
        throw new Error(`unexpected ${method}`)
      },
    }

    const mobile = new MobileBotHomeClient(pagedClient as never)
    const caught = await mobile.catchUp('bot-1')
    expect(caught).toEqual({ resynced: false, applied: 201 })
    expect(mobile.stateFor('bot-1').lastChangeSeq).toBe(201)
    expect(mobile.stateFor('bot-1').entries[0]?.revision).toBe(201)
    expect(mobile.stateFor('bot-1').entries[0]?.status).toBe('completed')
    expect(mobile.stateFor('bot-1').entries[0]?.text).toBe('final revision 201')

    await mobile.send('bot-1', 'phone msg with gap', { clientMessageId: 'cid-gap-1' })
    expect(mobile.stateFor('bot-1').lastChangeSeq).toBe(201)
    await mobile.catchUp('bot-1')
    expect(mobile.stateFor('bot-1').lastChangeSeq).toBe(203)
    expect(mobile.stateFor('bot-1').entries.map((e) => e.text)).toContain('from desktop before phone send')
  })

  it('stages attachments, forwards ordered attachments with replyToEntryId and quoteText, and launches suggestions', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const client = {
      rpc: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params })
        if (method === 'bot.home.stageAttachment') {
          return {
            id: params.id ?? 'att-1',
            refId: 'attref_mobile_1',
            environmentId: 'local',
            botId: 'bot-1',
            name: params.name,
            mimeType: params.mimeType,
            size: 12,
            kind: 'image',
            status: 'ready',
          }
        }
        if (method === 'bot.home.send') {
          return {
            accepted: true,
            deduplicated: false,
            request: { requestId: 'req-m1' },
            entry: {
              entryId: 'e-m1',
              homeId,
              botId: 'bot-1',
              position: 1,
              revision: 1,
              changeSeq: 1,
              authorKind: 'user',
              authorId: 'phone:1',
              requestId: 'req-m1',
              replyToEntryId: params.replyToEntryId,
              quoteText: params.quoteText,
              attachments: params.attachments,
              status: 'completed',
              text: String(params.text),
              createdAt: '2026-12-31T00:00:00Z',
              updatedAt: '2026-12-31T00:00:00Z',
            },
            task: { taskId: 't-m1', status: 'open' },
            invocation: { invocationId: 'inv-m1' },
          }
        }
        if (method === 'bot.home.launchSuggestion') {
          return {
            launched: true,
            deduplicated: false,
            requestId: 'req-sug-1',
            suggestion: {
              suggestionId: String(params.suggestionId),
              homeId,
              botId: 'bot-1',
              entryId: 'e-card',
              sourceEnvironmentId: 'local',
              title: 'Fix test',
              tldr: 'Stabilize timer',
              prompt: 'Fix timer race',
              state: 'launched',
              launchedRequestId: 'req-sug-1',
              createdAt: '2026-12-31T00:00:00Z',
              launchedAt: '2026-12-31T00:00:01Z',
            },
          }
        }
        throw new Error(`unexpected ${method}`)
      },
    }

    const mobile = new MobileBotHomeClient(client as never)
    const staged = await mobile.stageAttachment('bot-1', { name: 'shot.png', mimeType: 'image/png', base64: 'AQID' })
    expect(staged.refId).toBe('attref_mobile_1')

    const sent = await mobile.send('bot-1', '', {
      clientMessageId: 'cid-img-quote',
      attachments: [staged],
      replyToEntryId: 'entry-opt',
      quoteText: 'Option 2',
    })
    expect(sent.entry.replyToEntryId).toBe('entry-opt')
    expect(sent.entry.quoteText).toBe('Option 2')
    expect(sent.entry.attachments).toHaveLength(1)
    expect(calls[1]?.params).toMatchObject({
      text: '',
      replyToEntryId: 'entry-opt',
      quoteText: 'Option 2',
    })

    const launched = await mobile.launchSuggestion('bot-1', 'sug-1')
    expect(launched.launched).toBe(true)
    expect(mobile.stateFor('bot-1').suggestions[0]?.state).toBe('launched')
  })

  it('stages both images and non-image documents via ChatRuntime with deterministic stagingKeys and resumes cleanly after partial staging failure', async () => {
    const homeId = botHomeIdFor('bot-doc')
    const stageCalls: Array<Record<string, unknown>> = []
    const sendCalls: Array<Record<string, unknown>> = []
    let failSecondOnce = true

    const fakeRelay = {
      environmentId: 'local',
      rpc: async (method: string, params: Record<string, unknown>) => {
        if (method === 'environment.descriptor') {
          return {
            capabilities: {
              methods: ['bot.home.open', 'bot.home.read', 'bot.home.subscribe', 'bot.home.send', 'bot.home.stageAttachment', 'bot.home.markRead'],
            },
          }
        }
        if (method === 'bot.home.open') {
          return {
            home: { kind: 'bot_home', botId: 'bot-doc', homeId, environmentId: 'local', projectPath: '/bots/bot-doc' },
            activeRevision: 'r1',
            lastWorkingRevision: 'r1',
            latestChangeSeq: 0,
            unreadCount: 0,
            readPosition: 0,
            previewText: null,
            pendingInteractions: [],
            activeTasks: [],
          }
        }
        if (method === 'bot.home.read') {
          return {
            home: { kind: 'bot_home', botId: 'bot-doc', homeId, environmentId: 'local', projectPath: '/bots/bot-doc' },
            entries: [],
            hasMore: false,
            nextBeforePosition: null,
            snapshotChangeSeq: 0,
            tasks: [],
            pendingInteractions: [],
          }
        }
        if (method === 'bot.home.subscribe') {
          return { homeId, events: [], latestChangeSeq: 1, resyncRequired: false }
        }
        if (method === 'bot.home.stageAttachment') {
          stageCalls.push(params)
          if (failSecondOnce && String(params.name) === 'spec.pdf') {
            failSecondOnce = false
            throw new Error('temporary upload failure')
          }
          return {
            id: params.id,
            refId: `attref_${String(params.stagingKey)}`,
            botId: 'bot-doc',
            environmentId: 'local',
            name: params.name,
            mimeType: params.mimeType,
            size: 10,
            kind: String(params.mimeType).startsWith('image/') ? 'image' : 'document',
            status: 'ready',
          }
        }
        if (method === 'bot.home.send') {
          sendCalls.push(params)
          return {
            accepted: true,
            deduplicated: false,
            request: { requestId: 'req-doc-1' },
            entry: {
              entryId: 'e-doc-1',
              homeId,
              botId: 'bot-doc',
              position: 1,
              revision: 1,
              changeSeq: 1,
              authorKind: 'user',
              authorId: 'phone:1',
              requestId: 'req-doc-1',
              replyToEntryId: params.replyToEntryId,
              quoteText: params.quoteText,
              attachments: params.attachments,
              status: 'completed',
              text: String(params.text),
              createdAt: '2026-12-31T00:00:00Z',
              updatedAt: '2026-12-31T00:00:00Z',
            },
            task: { taskId: 't-doc-1', status: 'open' },
            invocation: { invocationId: 'inv-doc-1' },
          }
        }
        if (method === 'bot.home.markRead') return { ok: true }
        throw new Error(`unexpected ${method}`)
      },
      controlledRpc: vi.fn(),
      onSessionEvent: () => () => {},
      subscribeSession: async () => {},
    }

    const { ChatRuntime } = await import('./runtime')
    const runtime = new ChatRuntime(fakeRelay as never, () => {})
    await runtime.open('/bots/bot-doc', homeId)
    runtime.send('', {
      clientMessageId: 'cid-doc-retry',
      replyToEntryId: 'entry-a',
      quoteText: 'Option 2',
      images: [
        { id: 'img-1', name: 'shot.png', mimeType: 'image/png', base64: 'AQID' },
        { id: 'doc-1', name: 'spec.pdf', mimeType: 'application/pdf', base64: 'JVBERi0=' },
      ],
    })

    await vi.waitFor(() => {
      expect(stageCalls).toHaveLength(2)
      expect(sendCalls).toHaveLength(0)
    })

    runtime.resendFailedMessage('cid-doc-retry')
    await vi.waitFor(() => {
      expect(sendCalls).toHaveLength(1)
    })

    expect(stageCalls.map((c) => c.stagingKey)).toEqual([
      'cid-doc-retry:att:0',
      'cid-doc-retry:att:1',
      'cid-doc-retry:att:1',
    ])
    expect(sendCalls[0]).toMatchObject({
      clientMessageId: 'cid-doc-retry',
      replyToEntryId: 'entry-a',
      quoteText: 'Option 2',
      attachments: [
        expect.objectContaining({ refId: 'attref_cid-doc-retry:att:0', name: 'shot.png', kind: 'image' }),
        expect.objectContaining({ refId: 'attref_cid-doc-retry:att:1', name: 'spec.pdf', kind: 'document' }),
      ],
    })
    runtime.dispose()
  })

  it('projects rich Bot Home posts, liveReveal only on live catchUp, and launches task suggestions via ChatRuntime', async () => {
    const homeId = botHomeIdFor('bot-rich')
    let suggestionState: 'pending' | 'launched' = 'pending'
    const liveEvents: Array<Record<string, unknown>> = []
    const launchCalls: Array<Record<string, unknown>> = []

    const fakeRelay = {
      environmentId: 'local',
      rpc: async (method: string, params: Record<string, unknown>) => {
        if (method === 'environment.descriptor') {
          return {
            capabilities: {
              methods: ['bot.home.open', 'bot.home.read', 'bot.home.subscribe', 'bot.home.launchSuggestion', 'bot.home.markRead'],
            },
          }
        }
        if (method === 'bot.home.open') {
          return {
            home: { kind: 'bot_home', botId: 'bot-rich', homeId, environmentId: 'local', projectPath: '/bots/bot-rich' },
            activeRevision: 'r1',
            lastWorkingRevision: 'r1',
            latestChangeSeq: 1,
            unreadCount: 0,
            readPosition: 0,
            previewText: null,
            pendingInteractions: [],
            activeTasks: [],
          }
        }
        if (method === 'bot.home.read') {
          return {
            home: { kind: 'bot_home', botId: 'bot-rich', homeId, environmentId: 'local', projectPath: '/bots/bot-rich' },
            entries: [
              {
                entryId: 'e-history',
                homeId,
                botId: 'bot-rich',
                position: 1,
                revision: 1,
                changeSeq: 1,
                authorKind: 'bot',
                authorId: 'bot-rich',
                requestId: 'r-hist',
                status: 'completed',
                text: 'Historical post',
                widgets: [{
                  id: 'w-sug-1',
                  template: '@native/ui/task-suggestion',
                  title: 'Cache deps',
                  data: {
                    suggestionId: 'sug-m1',
                    botId: 'bot-rich',
                    title: 'Cache deps',
                    tldr: 'Speed up builds',
                    prompt: 'Add cache step',
                  },
                }],
                createdAt: '2026-12-31T00:00:00Z',
                updatedAt: '2026-12-31T00:00:00Z',
              },
            ],
            suggestions: [{
              suggestionId: 'sug-m1',
              homeId,
              botId: 'bot-rich',
              entryId: 'e-history',
              sourceEnvironmentId: 'local',
              title: 'Cache deps',
              tldr: 'Speed up builds',
              prompt: 'Add cache step',
              state: suggestionState,
              createdAt: '2026-12-31T00:00:00Z',
              updatedAt: '2026-12-31T00:00:00Z',
            }],
            hasMore: false,
            nextBeforePosition: null,
            snapshotChangeSeq: 1,
            tasks: [],
            pendingInteractions: [],
          }
        }
        if (method === 'bot.home.subscribe') {
          const after = Number(params.afterChangeSeq ?? 0)
          const pending = liveEvents.filter((e) => Number(e.changeSeq) > after)
          return {
            homeId,
            events: pending,
            latestChangeSeq: pending.at(-1)?.changeSeq ?? Math.max(after, 1),
            resyncRequired: false,
          }
        }
        if (method === 'bot.home.launchSuggestion') {
          launchCalls.push(params)
          suggestionState = 'launched'
          return {
            launched: true,
            deduplicated: false,
            requestId: 'req-launched-1',
            suggestion: {
              suggestionId: String(params.suggestionId),
              homeId,
              botId: 'bot-rich',
              entryId: 'e-history',
              sourceEnvironmentId: 'local',
              title: 'Cache deps',
              tldr: 'Speed up builds',
              prompt: 'Add cache step',
              state: 'launched',
              launchedRequestId: 'req-launched-1',
              createdAt: '2026-12-31T00:00:00Z',
              updatedAt: '2026-12-31T00:00:02Z',
            },
          }
        }
        if (method === 'bot.home.markRead') return { ok: true }
        throw new Error(`unexpected ${method}`)
      },
      controlledRpc: vi.fn(),
      onSessionEvent: () => () => {},
      subscribeSession: async () => {},
    }

    const { ChatRuntime } = await import('./runtime')
    const runtime = new ChatRuntime(fakeRelay as never, () => {})
    await runtime.open('/bots/bot-rich', homeId)

    expect(runtime.session.messages).toHaveLength(1)
    expect(runtime.session.messages[0]?.metadata?.botHome?.liveReveal).toBeUndefined()
    expect(launchCalls).toHaveLength(0)

    liveEvents.push({
      changeSeq: 2,
      homeId,
      botId: 'bot-rich',
      kind: 'entry_upsert',
      entry: {
        entryId: 'e-live',
        homeId,
        botId: 'bot-rich',
        position: 2,
        revision: 1,
        changeSeq: 2,
        authorKind: 'bot',
        authorId: 'bot-rich',
        requestId: 'r-live',
        status: 'completed',
        text: 'Fresh live post',
        createdAt: '2026-12-31T00:00:05Z',
        updatedAt: '2026-12-31T00:00:05Z',
      },
      timestamp: '2026-12-31T00:00:05Z',
    })
    await runtime.syncBotHome()
    expect(runtime.session.messages[1]?.metadata?.botHome?.liveReveal).toBe(true)

    await runtime.launchBotHomeSuggestion('sug-m1', 'bot-rich')
    expect(launchCalls).toEqual([{ botId: 'bot-rich', suggestionId: 'sug-m1' }])
    const sugResult = runtime.session.messages[0]?.content.find((b) => b.type === 'tool_result')
    expect(sugResult?.type === 'tool_result' ? JSON.parse(sugResult.summary).taskSuggestion.state : null).toBe('launched')
    runtime.dispose()
  })
})
