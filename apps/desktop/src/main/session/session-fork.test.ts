import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatMessage } from '@superone/shared/agent-types'
import type { SessionRecord } from './session-repo'

const { getSessionRecordMock, loadSessionStateBySidMock, forkSessionRecordMock, getSessionProviderMock, sdkForkSessionMock, withEphemeralAppServerRequestMock, forkOpenCodeSessionMock, activateWorktreeMock } = vi.hoisted(() => ({
  getSessionRecordMock: vi.fn(),
  loadSessionStateBySidMock: vi.fn(),
  forkSessionRecordMock: vi.fn(),
  getSessionProviderMock: vi.fn(),
  sdkForkSessionMock: vi.fn(),
  withEphemeralAppServerRequestMock: vi.fn(),
  forkOpenCodeSessionMock: vi.fn(async () => 'opencode-forked'),
  activateWorktreeMock: vi.fn(),
}))

vi.mock('../logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}))
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ forkSession: sdkForkSessionMock }))
vi.mock('../codex/codex-experiment-service', () => ({
  getSharedCodexService: () => ({ withEphemeralAppServerRequest: withEphemeralAppServerRequestMock }),
}))
vi.mock('./session-repo', () => ({
  getSessionRecord: getSessionRecordMock,
  loadSessionStateBySid: loadSessionStateBySidMock,
  forkSessionRecord: forkSessionRecordMock,
}))
vi.mock('./session-provider-repo', () => ({ getSessionProvider: getSessionProviderMock }))
vi.mock('./backends/opencode-fork', () => ({ forkOpenCodeSession: forkOpenCodeSessionMock }))
vi.mock('../git/worktree-ops', () => ({
  activateWorktree: activateWorktreeMock,
  gitErrorMessage: (error: unknown) => String(error),
}))
// Stub the backend classes so the real harness registry loads without pulling
// in the heavy Electron-laden backend modules — fork never instantiates them.
vi.mock('./backends/claude-backend', () => ({ ClaudeBackend: class {} }))
vi.mock('./backends/codex-backend', () => ({ CodexBackend: class {} }))
vi.mock('./backends/acp-backend', () => ({ AcpBackend: class {} }))
vi.mock('./backends/opencode-backend', () => ({ OpenCodeBackend: class {} }))

import { forkSession } from './session-fork'

const gitRunMock = vi.hoisted(() => vi.fn(async () => ''))
vi.mock('../git/git-run', () => ({ gitRun: gitRunMock }))

let tmpRoot: string
let configDir: string
let projectPath: string

function makeRecord(over: Partial<SessionRecord>): SessionRecord {
  return {
    id: 's-src', projectPath, projectId: 'p1', providerId: 'claude-base',
    harnessId: 'claude', providerSessionId: 'provider-src', title: 'Source',
    isWorktree: false, gitBranch: null, worktreePath: null, isPinned: false,
    isHidden: false, totalCostUsd: 0, contextTokens: 0, createdAt: '', lastUserMessageAt: null,
    apiProviderId: null, acpAgentId: null, selectedModel: null, selectedEffort: null, ...over,
  }
}

function msg(id: string, role: 'user' | 'assistant', over: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role, status: 'complete', content: [], createdAt: '', providerId: 'p', ...over }
}

function setupSource(record: SessionRecord, messages: ChatMessage[]) {
  getSessionRecordMock.mockReturnValue(record)
  loadSessionStateBySidMock.mockReturnValue({ record, messages })
}

beforeEach(() => {
  vi.clearAllMocks()
  tmpRoot = mkdtempSync(join(tmpdir(), 'fork-test-'))
  configDir = join(tmpRoot, 'config')
  projectPath = join(tmpRoot, 'repo')
  mkdirSync(projectPath, { recursive: true })
  process.env.CLAUDE_CONFIG_DIR = configDir
  getSessionProviderMock.mockReturnValue({ id: 'claude-base', config: {} })
})

afterEach(() => {
  delete process.env.CLAUDE_CONFIG_DIR
  rmSync(tmpRoot, { recursive: true, force: true })
})

function stubClaudeSdkFork() {
  sdkForkSessionMock.mockImplementation(async () => {
    const dir = join(configDir, 'projects', 'src-slug')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'claude-forked.jsonl'), '{}')
    return { sessionId: 'claude-forked' }
  })
}

describe('forkSession harness dispatch', () => {
  it('rolls back a worktree when the admitted control is revoked during transcript cloning', async () => {
    const worktreePath = join(tmpRoot, 'worktree')
    mkdirSync(worktreePath)
    activateWorktreeMock.mockResolvedValue({ path: worktreePath })
    setupSource(makeRecord({}), [])
    let controlled = true
    sdkForkSessionMock.mockImplementation(async () => {
      const dir = join(configDir, 'projects', 'src-slug')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'claude-forked.jsonl'), '{}')
      controlled = false
      return { sessionId: 'claude-forked' }
    })
    const assertControl = () => {
      if (!controlled) throw Object.assign(new Error('lease stale'), { code: 'lease_stale' })
    }
    await expect(forkSession({ sessionId: 's-src', mode: 'worktree' }, assertControl)).rejects.toMatchObject({ code: 'lease_stale' })
    expect(forkSessionRecordMock).not.toHaveBeenCalled()
    expect(gitRunMock).toHaveBeenCalledWith(projectPath, ['worktree', 'remove', '--force', worktreePath])
  })

  it('rolls back without cloning when control is revoked during worktree creation', async () => {
    setupSource(makeRecord({}), [])
    let controlled = true
    const worktreePath = join(tmpRoot, 'worktree')
    activateWorktreeMock.mockImplementationOnce(async () => { controlled = false; return { path: worktreePath } })
    await expect(forkSession({ sessionId: 's-src' }, () => {
      if (!controlled) throw Object.assign(new Error('lease stale'), { code: 'lease_stale' })
    })).rejects.toMatchObject({ code: 'lease_stale' })
    expect(sdkForkSessionMock).not.toHaveBeenCalled()
    expect(forkSessionRecordMock).not.toHaveBeenCalled()
    expect(gitRunMock).toHaveBeenCalledWith(projectPath, ['worktree', 'remove', '--force', worktreePath])
  })

  it('creates a clean worktree when carrying local changes is disabled', async () => {
    const worktreePath = join(tmpRoot, 'worktree')
    mkdirSync(worktreePath)
    activateWorktreeMock.mockResolvedValue({ ok: true, path: worktreePath, recordedBranch: null })
    setupSource(makeRecord({ harnessId: 'claude', providerSessionId: 'claude-src' }), [])
    stubClaudeSdkFork()

    const result = await forkSession({
      sessionId: 's-src',
      mode: 'worktree',
      carryLocalChanges: false,
    })

    expect(result.ok).toBe(true)
    expect(activateWorktreeMock).toHaveBeenCalledWith(projectPath, {
      baseBranch: 'HEAD',
      mode: 'detach',
      carryLocalChanges: false,
    })
  })

  it('forks a Claude session, resolving upToMessageId from the selected turn anchor', async () => {
    setupSource(makeRecord({ harnessId: 'claude', providerSessionId: 'claude-src' }), [
      msg('u1', 'user'),
      msg('a1', 'assistant', { metadata: { forkAnchorId: 'anchor-a1' } }),
      msg('u2', 'user'),
      msg('a2', 'assistant', { metadata: { forkAnchorId: 'anchor-a2' } }),
    ])
    stubClaudeSdkFork()

    const result = await forkSession({ sessionId: 's-src', mode: 'local', forkFromMessageId: 'a1' })

    expect(result.ok).toBe(true)
    expect(sdkForkSessionMock).toHaveBeenCalledWith('claude-src', { upToMessageId: 'anchor-a1' })
    expect(forkSessionRecordMock).toHaveBeenCalledWith(
      expect.objectContaining({ providerSessionId: 'claude-forked', forkFromMessageId: 'a1' }),
    )
  })

  it('full-copies a Claude session without loading the transcript when no fork message is given', async () => {
    setupSource(makeRecord({ harnessId: 'claude', providerSessionId: 'claude-src' }), [])
    stubClaudeSdkFork()

    await forkSession({ sessionId: 's-src', mode: 'local' })

    expect(sdkForkSessionMock).toHaveBeenCalledWith('claude-src', undefined)
    expect(loadSessionStateBySidMock).not.toHaveBeenCalled()
  })

  it('forks a Codex session through the anchor turnId in a single thread/fork call', async () => {
    setupSource(makeRecord({ harnessId: 'codex', providerId: 'codex-base', providerSessionId: 'thread-src' }), [
      msg('u1', 'user'), msg('a1', 'assistant', { metadata: { codex: { threadId: null, turnId: 'turn-a1', usage: null, items: [] } } }),
      msg('u2', 'user'), msg('a2', 'assistant', { metadata: { codex: { threadId: null, turnId: 'turn-a2', usage: null, items: [] } } }),
      msg('u3', 'user'), msg('a3', 'assistant'),
    ])
    const calls: Array<[string, unknown]> = []
    withEphemeralAppServerRequestMock.mockImplementation(async (_p: string, fn: (r: unknown) => Promise<unknown>) => {
      const request = vi.fn(async (method: string, params: unknown) => {
        calls.push([method, params])
        return method === 'thread/fork' ? { thread: { id: 'thread-forked' } } : {}
      })
      return fn(request)
    })

    const result = await forkSession({ sessionId: 's-src', mode: 'local', forkFromMessageId: 'a1' })

    expect(result.ok).toBe(true)
    expect(calls).toEqual([
      ['thread/fork', { threadId: 'thread-src', lastTurnId: 'turn-a1' }],
    ])
    expect(withEphemeralAppServerRequestMock).toHaveBeenCalledTimes(1)
    expect(forkSessionRecordMock).toHaveBeenCalledWith(
      expect.objectContaining({ providerSessionId: 'thread-forked', forkFromMessageId: 'a1' }),
    )
  })

  it('resolves the fork boundary when the anchor message has no persisted turnId', async () => {
    setupSource(makeRecord({ harnessId: 'codex', providerId: 'codex-base', providerSessionId: 'thread-src' }), [
      msg('u1', 'user'), msg('a1', 'assistant'),
      msg('u2', 'user'), msg('a2', 'assistant'),
      msg('u3', 'user'), msg('a3', 'assistant'),
    ])
    const calls: Array<[string, unknown]> = []
    withEphemeralAppServerRequestMock.mockImplementation(async (_p: string, fn: (r: unknown) => Promise<unknown>) => {
      const request = vi.fn(async (method: string, params: unknown) => {
        calls.push([method, params])
        if (method === 'thread/turns/list') return { data: [{ id: 'turn-a3' }, { id: 'turn-a2' }], nextCursor: null }
        return method === 'thread/fork' ? { thread: { id: 'thread-forked' } } : {}
      })
      return fn(request)
    })

    const result = await forkSession({ sessionId: 's-src', mode: 'local', forkFromMessageId: 'a1' })

    expect(result.ok).toBe(true)
    expect(calls).toEqual([
      ['thread/turns/list', { threadId: 'thread-src', sortDirection: 'desc', itemsView: 'notLoaded', limit: 2 }],
      ['thread/fork', { threadId: 'thread-src', beforeTurnId: 'turn-a2' }],
    ])
    expect(forkSessionRecordMock).toHaveBeenCalledWith(
      expect.objectContaining({ providerSessionId: 'thread-forked', forkFromMessageId: 'a1' }),
    )
  })

  it('full-copies a Codex session without loading the transcript when no fork message is given', async () => {
    setupSource(makeRecord({ harnessId: 'codex', providerId: 'codex-base', providerSessionId: 'thread-src' }), [])
    const methods: string[] = []
    withEphemeralAppServerRequestMock.mockImplementation(async (_p: string, fn: (r: unknown) => Promise<unknown>) => {
      const request = vi.fn(async (method: string) => {
        methods.push(method)
        return method === 'thread/fork' ? { thread: { id: 'thread-forked' } } : {}
      })
      return fn(request)
    })

    await forkSession({ sessionId: 's-src', mode: 'local' })

    expect(methods).toEqual(['thread/fork'])
    expect(loadSessionStateBySidMock).not.toHaveBeenCalled()
  })

  it('passes OpenCode provider config and persisted message anchor into the cold fork', async () => {
    const config = { serverUrl: 'http://127.0.0.1:4000', serverPassword: 'secret' }
    setupSource(makeRecord({
      harnessId: 'opencode', providerId: 'opencode-custom', providerSessionId: 'opencode-src',
    }), [
      msg('u1', 'user'),
      msg('a1', 'assistant', { metadata: { forkAnchorId: 'provider-a1' } }),
    ])
    getSessionProviderMock.mockReturnValue({ id: 'opencode-custom', config })

    const result = await forkSession({ sessionId: 's-src', mode: 'local', forkFromMessageId: 'a1' })

    expect(result.ok).toBe(true)
    expect(forkOpenCodeSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        providerSessionId: 'opencode-src',
        cwd: projectPath,
        providerConfig: config,
      }),
      projectPath,
      expect.objectContaining({ forkFromMessageId: 'a1' }),
    )
  })

  it('uses mention-session fallback for Antigravity worktree, local, and truncated forks without calling Grok', async () => {
    const worktreePath = join(tmpRoot, 'agy-wt')
    mkdirSync(worktreePath)
    activateWorktreeMock.mockResolvedValue({ path: worktreePath })
    setupSource(
      makeRecord({
        harnessId: 'acp-antigravity',
        providerId: 'acp-antigravity-base',
        acpAgentId: 'antigravity',
        providerSessionId: 'agy-src',
        title: 'Agy Task',
      }),
      [
        msg('u1', 'user'),
        msg('a1', 'assistant'),
        msg('u2', 'user'),
      ],
    )
    getSessionProviderMock.mockReturnValue({ id: 'acp-antigravity-base', config: { agentId: 'antigravity' } })

    const wtResult = await forkSession({ sessionId: 's-src', mode: 'worktree' })
    expect(wtResult).toMatchObject({ ok: true, worktreePath })
    expect(forkSessionRecordMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sourceId: 's-src',
        providerSessionId: null,
        worktreePath,
        forkMeta: expect.objectContaining({
          sourceSessionId: 's-src',
          pendingPreamble: expect.stringContaining('<superone-session><title>Agy Task</title><sessionId>s-src</sessionId></superone-session>'),
        }),
      }),
    )

    const truncatedLocal = await forkSession({ sessionId: 's-src', mode: 'local', forkFromMessageId: 'a1' })
    expect(truncatedLocal.ok).toBe(true)
    expect(forkSessionRecordMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sourceId: 's-src',
        providerSessionId: null,
        forkFromMessageId: 'a1',
        forkMeta: expect.objectContaining({
          sourceSessionId: 's-src',
          forkFromMessageId: 'a1',
          pendingPreamble: expect.stringContaining('<upToMessageId>a1</upToMessageId>'),
        }),
      }),
    )
  })

  it('allows mention-forking a session without providerSessionId when messages exist', async () => {
    setupSource(
      makeRecord({
        harnessId: 'acp-antigravity',
        providerId: 'acp-antigravity-base',
        acpAgentId: 'antigravity',
        providerSessionId: null,
      }),
      [msg('u1', 'user')],
    )
    getSessionProviderMock.mockReturnValue({ id: 'acp-antigravity-base', config: { agentId: 'antigravity' } })

    const result = await forkSession({ sessionId: 's-src', mode: 'local' })
    expect(result.ok).toBe(true)
    expect(forkSessionRecordMock).toHaveBeenCalledWith(
      expect.objectContaining({ providerSessionId: null }),
    )
  })
})
