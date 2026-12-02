import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDraftStore, DraftControl } from '@superone/runtime/drafts'
import type { DraftOpenResult } from '@superone/shared/environment'

vi.mock('../../logger', () => ({ default: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } }))
vi.mock('../../git/worktree-ops', () => ({ activateWorktree: vi.fn() }))
vi.mock('../../git/git-run', () => ({ gitRun: vi.fn(async () => ''), ghRun: vi.fn() }))

import { activateWorktree } from '../../git/worktree-ops'
import { gitRun } from '../../git/git-run'
import { connectPhone, phoneDomain } from '../phone-endpoint-test-fixtures'
import type { DesktopContinuations } from '../../session/session-continuation'

const cleanup: Array<() => void> = []
afterEach(() => { while (cleanup.length) cleanup.pop()!(); vi.clearAllMocks() })

function createDomain(extra: Parameters<typeof phoneDomain>[1] = {}) {
  const db = new Database(':memory:')
  cleanup.push(() => db.close())
  const drafts = new DraftControl(createDraftStore(db))
  return { ...phoneDomain(cleanup, { drafts, ...extra }), drafts }
}

describe('phone endpoint: native creation', () => {
  it.each(['lan', 'relay'] as const)('retains the chosen id, agent and worktree selections over %s and dedupes a lost receipt', async (transport) => {
    const { domain, projectDir, sessions } = createDomain()
    const worktree = join(projectDir, 'worktree')
    mkdirSync(worktree)
    vi.mocked(activateWorktree).mockResolvedValue({ ok: true, path: worktree, recordedBranch: null })
    const created = vi.spyOn(sessions, 'createSession')
    const phone = await connectPhone(domain, { transport })
    cleanup.push(phone.close)
    const input = { projectId: 'p1', harnessId: 'acp', sessionId: 'chosen', acpAgentId: 'grok', worktreeBranch: 'HEAD', worktreeMode: 'detach', worktreeCarryLocalChanges: false, options: { model: 'm', effort: 'high', mode: 'build', agentPreset: 'preset', additionalDirectories: ['/extra'] } }
    const result = await phone.rpc('session.create', input, 'native-create')
    expect(result).toMatchObject({ sessionId: 'chosen', cwd: worktree, model: 'm', effort: 'high', mode: 'build', agentPreset: 'preset' })
    expect(created).toHaveBeenCalledWith(expect.objectContaining({ id: 'chosen', providerId: 'acp-grok', acpAgentId: 'grok', cwd: worktree, gitBranch: null, model: 'm', additionalDirectories: ['/extra'] }))
    expect(activateWorktree).toHaveBeenCalledWith(projectDir, { baseBranch: 'HEAD', mode: 'detach', branchName: undefined, carryLocalChanges: false })
    expect(await phone.rpc('session.create', input, 'native-create')).toEqual(result)
    expect(created).toHaveBeenCalledOnce()
    expect(domain.leases.get({ environmentId: domain.identity.environmentId, sessionId: 'chosen' })?.delegate).toBe('phone:phone-1')
  })

  // The desktop reads a recorded branch as "in a worktree" and hides the
  // checkout's branch chip, so a main-checkout pick is only a checkout.
  it('checks out a main-checkout branch pick without recording it on the session', async () => {
    const { domain, projectDir, sessions } = createDomain()
    const created = vi.spyOn(sessions, 'createSession')
    const phone = await connectPhone(domain)
    cleanup.push(phone.close)
    await phone.rpc('session.create', { projectId: 'p1', harnessId: 'codex', sessionId: 'phone-codex', gitBranch: 'feature' })
    expect(gitRun).toHaveBeenCalledWith(projectDir, ['checkout', 'feature'])
    expect(created.mock.calls[0]![0]).not.toHaveProperty('gitBranch')
  })

  it('promotes only an empty session authorized by the current draft holder', async () => {
    const { domain, drafts, projectDir, sessions, own } = createDomain()
    drafts.upsert({ id: 'draft', text: 'input', projectPath: projectDir, originSessionId: 'own' })
    const phone = await connectPhone(domain, { deviceId: 'a' })
    const other = await connectPhone(domain, { deviceId: 'b' })
    cleanup.push(phone.close, other.close)
    const opened = await phone.rpc<DraftOpenResult>('draft.open', { draftId: 'draft' })
    const input = { projectId: 'p1', harnessId: 'codex', sessionId: 'own', draftId: 'draft', draftLeaseId: opened.leaseId, options: { model: 'saved' } }
    await expect(other.rpc('session.create', input)).rejects.toThrow('Draft control was released')
    expect(sessions.getSession('own')).toBe(own)
    const created = vi.spyOn(sessions, 'createSession')
    expect(await phone.rpc('session.create', input)).toMatchObject({ sessionId: 'own', model: 'saved' })
    expect(sessions.getSession('own')).not.toBe(own)
    expect(created).toHaveBeenCalledWith(expect.objectContaining({ id: 'own', providerId: 'codex-base' }))
    await expect(phone.rpc('session.create', { projectId: 'p1', sessionId: 'own' })).rejects.toThrow('Session already exists')
  })

  it('rechecks the draft grant after worktree activation and rolls back without persisting a session', async () => {
    const { domain, drafts, projectDir, store, sessions } = createDomain()
    drafts.upsert({ id: 'draft', text: 'input', projectPath: projectDir })
    const phone = await connectPhone(domain, { deviceId: 'a' })
    cleanup.push(phone.close)
    const opened = await phone.rpc<DraftOpenResult>('draft.open', { draftId: 'draft' })
    const path = join(projectDir, 'new-worktree')
    vi.mocked(activateWorktree).mockImplementation(async () => {
      drafts.releaseDevice('phone:a')
      return { ok: true, path, recordedBranch: null }
    })
    await expect(phone.rpc('session.create', { projectId: 'p1', sessionId: 'new', worktreeBranch: 'HEAD', worktreeMode: 'detach', draftId: 'draft', draftLeaseId: opened.leaseId })).rejects.toThrow('Draft control was released')
    expect(store.rows.has('new')).toBe(false)
    expect(sessions.getSession('new')).toBeNull()
    expect(gitRun).toHaveBeenCalledWith(projectDir, ['worktree', 'remove', '--force', path])
  })

  it.each([{ sessionId: '../escape' }, { worktreeMode: 'detach' }, { draftId: 'draft' }, { options: { model: 3 } }])('rejects malformed native selections before writes: %j', async (selection) => {
    const { domain, store } = createDomain()
    const phone = await connectPhone(domain)
    cleanup.push(phone.close)
    const before = store.rows.size
    await expect(phone.rpc('session.create', { projectId: 'p1', ...selection })).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(store.rows.size).toBe(before)
    expect(activateWorktree).not.toHaveBeenCalled()
  })
})

describe('phone endpoint: continuing a session', () => {
  function continuations(overrides: Partial<DesktopContinuations> = {}) {
    const calls: string[] = []
    const port: DesktopContinuations = {
      assert: (from, source) => { calls.push(`assert ${from} stored=${source.stored} live=${!!source.live}`) },
      continue: (from, to) => { calls.push(`continue ${from}->${to}`) },
      launch: () => ({ systemPromptAppend: 'child prompt', permissionMode: 'plan' }),
      ...overrides,
    }
    return { calls, extra: { continuations: async () => port } }
  }
  const refuse = () => { throw Object.assign(new Error('Session own is working'), { code: 'failed_precondition' }) }

  it('starts the successor as the old session ran, then hands over its channels and releases it', async () => {
    const { calls, extra } = continuations()
    const { domain, sessions } = createDomain(extra)
    const created = vi.spyOn(sessions, 'createSession')
    const phone = await connectPhone(domain)
    cleanup.push(phone.close)

    expect(await phone.rpc('session.create', { projectId: 'p1', harnessId: 'claude', sessionId: 'next', continuesFrom: 'own' }))
      .toMatchObject({ sessionId: 'next' })

    expect(created).toHaveBeenCalledWith(expect.objectContaining({ id: 'next', systemPromptAppend: 'child prompt', permissionMode: 'plan' }))
    expect(calls).toEqual(['assert own stored=true live=true', 'continue own->next'])
    expect(sessions.getSession('own')).toBeNull()
  })

  it('refuses before doing any work when the old session cannot be continued', async () => {
    const { extra } = continuations({ assert: refuse })
    const { domain, sessions, store } = createDomain(extra)
    const created = vi.spyOn(sessions, 'createSession')
    const phone = await connectPhone(domain)
    cleanup.push(phone.close)

    await expect(phone.rpc('session.create', { projectId: 'p1', sessionId: 'next', worktreeBranch: 'HEAD', continuesFrom: 'own' }))
      .rejects.toMatchObject({ code: 'failed_precondition' })
    expect(activateWorktree).not.toHaveBeenCalled()
    expect(created).not.toHaveBeenCalled()
    expect(store.rows.has('next')).toBe(false)
  })

  it('removes the new session when the handover fails, leaving the old one as it was', async () => {
    const { extra } = continuations({ continue: refuse })
    const { domain, sessions, store, own } = createDomain(extra)
    const phone = await connectPhone(domain)
    cleanup.push(phone.close)

    await expect(phone.rpc('session.create', { projectId: 'p1', sessionId: 'next', continuesFrom: 'own' }))
      .rejects.toMatchObject({ code: 'failed_precondition' })
    expect(store.rows.has('next')).toBe(false)
    expect(sessions.getSession('next')).toBeNull()
    expect(sessions.getSession('own')).toBe(own)
  })
})
