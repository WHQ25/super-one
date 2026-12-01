import { describe, expect, it, vi } from 'vitest'
import type { PendingInteraction } from '@superone/runtime/session'
import { NodeBotWorkRequests, workSessionAnswer, type NodeBotWorkRequestsDeps } from './bot-work-requests'

type Session = NonNullable<ReturnType<NodeBotWorkRequestsDeps['sessions']['get']>>

function setup() {
  const sessions = new Map<string, Session>()
  const grants = new Map<string, { grant_id: string; parent_session_id: string; child_session_id: string }>()
  const wakes = { enqueue: vi.fn(), cancelQueued: vi.fn() }
  const answerWorkRequest = vi.fn((_input: { sessionId: string; interactionId: string; allow?: boolean; answers?: unknown }) => true)
  /** The bots their desktop has paused. */
  const paused = new Set<string>()
  const add = (sessionId: string, fields: Partial<Session> = {}) => {
    sessions.set(sessionId, { sessionId, title: sessionId, cwd: '/home/node/.superone/bots/b1', botOwner: null, pendingInteraction: null, ...fields })
  }
  const spawn = (parent: string, child: string) => grants.set(child, { grant_id: `g-${child}`, parent_session_id: parent, child_session_id: child })
  const requests = new NodeBotWorkRequests({
    sessions: { get: (id) => sessions.get(id) ?? null, answerWorkRequest },
    store: {
      spawnGrantForChild: (child: string) => grants.get(child) ?? null,
      startedSpawnGrants: () => [...grants.values()],
    } as unknown as NodeBotWorkRequestsDeps['store'],
    wakes,
    paused: (botId) => paused.has(botId),
  })
  add('home', { botOwner: { botId: 'b1', role: 'home' } })
  add('work', { title: 'Fix CI', cwd: '/home/node/.superone/bots/b1/projects/app', botOwner: { botId: 'b1', role: 'work' } })
  spawn('home', 'work')
  const wait = (sessionId: string, pending: Partial<PendingInteraction> | null) => {
    const session = sessions.get(sessionId)!
    session.pendingInteraction = pending ? { interactionId: 'r1', kind: 'permission', toolName: 'Bash', input: { command: 'bun test' }, createdAt: 1, ...pending } as PendingInteraction : null
  }
  return { requests, sessions, wakes, answerWorkRequest, add, spawn, wait, paused }
}

describe('a bot\'s work sessions on this node', () => {
  it('hands a request to the session that started the work session, and withdraws it once it is answered', () => {
    const { requests, wakes, wait } = setup()
    wait('work', { blockedPath: '/etc/hosts' })
    requests.observe('work', 'session.permission_requested', {})
    expect(wakes.enqueue).toHaveBeenCalledTimes(1)
    const [parent, id, text] = wakes.enqueue.mock.calls[0]!
    expect([parent, id]).toEqual(['home', 'bot-work-request:work:r1:g-work'])
    expect(text).toContain('Your work session "Fix CI" (work) is waiting')
    expect(text).toContain('It works in /home/node/.superone/bots/b1/projects/app.')
    expect(text).toContain('Path: /etc/hosts — OUTSIDE the session\'s working directory and your home')
    expect(text).toContain('work_session_answer({ sessionId: "work", requestId: "r1", decision: "allow" | "deny", reason })')

    // The user, or the bot, answered: the queued turn for that request goes.
    requests.observe('work', 'session.permission_responded', { interactionId: 'r1', decision: 'allow' })
    expect(wakes.cancelQueued).toHaveBeenCalledWith('home', { prefixes: ['bot-work-request:work:r1:'] })
  })

  it('leaves with the user what is not a bot\'s to decide, and sessions that are not its work sessions', () => {
    const { requests, wakes, wait, add, spawn } = setup()
    wait('work', { requestKind: 'terminal_command_confirm', serverName: 'superone' })
    requests.observe('work', 'session.permission_requested', {})
    wait('work', { kind: 'session_cleanup_confirm' })
    requests.observe('work', 'session.permission_requested', {})

    // A session of nobody, a child of a user's session, a child of another bot's session, a work session's own child.
    add('plain-child', { pendingInteraction: null })
    spawn('home', 'plain-child')
    add('user-parent')
    add('orphan-work', { botOwner: { botId: 'b1', role: 'work' } })
    spawn('user-parent', 'orphan-work')
    add('other-home', { botOwner: { botId: 'b2', role: 'home' } })
    add('other-work', { botOwner: { botId: 'b1', role: 'work' } })
    spawn('other-home', 'other-work')
    add('nested', { botOwner: { botId: 'b1', role: 'work' } })
    spawn('work', 'nested')
    for (const sessionId of ['plain-child', 'orphan-work', 'other-work', 'nested']) {
      wait(sessionId, {})
      requests.observe(sessionId, 'session.permission_requested', {})
    }
    expect(wakes.enqueue).not.toHaveBeenCalled()
    expect(requests.pending('home')).toEqual([])
  })

  it('leaves a paused bot\'s requests to the user, and hands them over once it is resumed', () => {
    const { requests, wakes, answerWorkRequest, wait, paused } = setup()
    paused.add('b1')
    wait('work', {})
    requests.observe('work', 'session.permission_requested', {})
    expect(wakes.enqueue).not.toHaveBeenCalled()
    // The user can talk to a paused bot, and it still decides nothing.
    expect(requests.answer('home', { sessionId: 'work', requestId: 'r1', decision: 'allow' })).toEqual({ status: 'error', message: expect.stringContaining('The user paused you') })
    expect(answerWorkRequest).not.toHaveBeenCalled()

    paused.delete('b1')
    requests.rescan('work')
    expect(wakes.enqueue).toHaveBeenCalledTimes(1)
    expect(wakes.enqueue.mock.calls[0]!.slice(0, 2)).toEqual(['home', 'bot-work-request:work:r1:g-work'])
    // A session that waits for nothing is handed nothing.
    wait('work', null)
    requests.rescan('work')
    expect(wakes.enqueue).toHaveBeenCalledTimes(1)
  })

  it('lists what the caller\'s work sessions wait for, and nothing of another session\'s', () => {
    const { requests, wait, add, spawn } = setup()
    add('run', { botOwner: { botId: 'b1', role: 'run' } })
    add('work-2', { botOwner: { botId: 'b1', role: 'work' } })
    spawn('run', 'work-2')
    wait('work', { kind: 'plan', toolName: 'ExitPlanMode', input: { plan: '1. Refactor' } })
    wait('work-2', {})
    expect(requests.pending('home')).toEqual([{ sessionId: 'work', title: 'Fix CI', cwd: '/home/node/.superone/bots/b1/projects/app', requestId: 'r1', kind: 'plan', content: '1. Refactor' }])
    expect(requests.pending('run').map((item) => item.sessionId)).toEqual(['work-2'])
    expect(workSessionAnswer(requests, 'home', {})).toMatchObject({ status: 'ok', pending: [{ sessionId: 'work' }] })
  })

  it('answers through the node only for the session that started the work session', () => {
    const { requests, answerWorkRequest, wait, add } = setup()
    add('run', { botOwner: { botId: 'b1', role: 'run' } })
    wait('work', {})
    // Another session of the same bot, and the work session itself, may not.
    expect(requests.answer('run', { sessionId: 'work', requestId: 'r1', decision: 'allow' })).toEqual({ status: 'error', message: 'work is not a work session you started.' })
    expect(requests.answer('work', { sessionId: 'work', requestId: 'r1', decision: 'allow' }).status).toBe('error')
    expect(answerWorkRequest).not.toHaveBeenCalled()

    expect(requests.answer('home', { sessionId: 'work', requestId: 'r1' })).toEqual({ status: 'error', message: 'Pass decision: "allow" or "deny".' })
    expect(requests.answer('home', { sessionId: 'work', requestId: 'r1', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'allowed' })
    expect(answerWorkRequest).toHaveBeenLastCalledWith({ sessionId: 'work', interactionId: 'r1', allow: true })
    // A denial is passed on without its reason here, and the bot is told so.
    expect(requests.answer('home', { sessionId: 'work', requestId: 'r1', decision: 'deny', reason: 'Use the staging key.' })).toMatchObject({ status: 'ok', outcome: 'denied', note: expect.stringContaining('session_collab_send') })
    expect(answerWorkRequest).toHaveBeenLastCalledWith({ sessionId: 'work', interactionId: 'r1', allow: false })
  })

  it('answers a question by its questions, and reports a request that is gone or not the bot\'s', () => {
    const { requests, answerWorkRequest, wait } = setup()
    wait('work', { kind: 'question', toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which database?', options: [{ label: 'Postgres' }] }, { question: 'Run migrations?', options: [{ label: 'Yes' }] }] } })
    expect(requests.answer('home', { sessionId: 'work', requestId: 'r1', answers: ['Postgres'] })).toMatchObject({ status: 'error', message: expect.stringContaining('one non-empty string per question (2)') })
    expect(workSessionAnswer(requests, 'home', { sessionId: 'work', requestId: 'r1', answers: ['Postgres', ' Yes ', 7] })).toEqual({ status: 'ok', outcome: 'answered' })
    expect(answerWorkRequest).toHaveBeenLastCalledWith({ sessionId: 'work', interactionId: 'r1', answers: { 'Which database?': 'Postgres', 'Run migrations?': 'Yes' } })

    // Another request waits now, or none: the one named was answered already.
    expect(requests.answer('home', { sessionId: 'work', requestId: 'r0', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'already_answered' })
    wait('work', null)
    expect(requests.answer('home', { sessionId: 'work', requestId: 'r1', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'already_answered' })
    // The user answered between the check and the answer.
    wait('work', {})
    answerWorkRequest.mockReturnValueOnce(false)
    expect(requests.answer('home', { sessionId: 'work', requestId: 'r1', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'already_answered' })

    answerWorkRequest.mockClear()
    wait('work', { requestKind: 'mcp_elicitation', serverName: 'github' })
    expect(requests.answer('home', { sessionId: 'work', requestId: 'r1', decision: 'allow' })).toEqual({ status: 'error', message: 'This request needs the user; you cannot answer it.' })
    expect(answerWorkRequest).not.toHaveBeenCalled()
    expect(workSessionAnswer(requests, 'home', { sessionId: 'work' })).toMatchObject({ status: 'error', message: expect.stringContaining('together') })
  })
})
