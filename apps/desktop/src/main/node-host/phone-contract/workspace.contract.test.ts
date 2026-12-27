import { rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALL_AUTH_SCOPES, type ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { dispatchRpc, type RpcContext } from '@superone/runtime/server'

vi.mock('../../logger', () => ({ default: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } }))

import { connectPhone, phoneDomain } from '../phone-endpoint-test-fixtures'

const cleanup: Array<() => void> = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

describe('phone endpoint: workspace files and Git', () => {
  it.each(['lan', 'relay'] as const)('reports a real branch, dirty changes and detached commit through native git.status over %s', async transport => {
    const { domain, projectDir } = phoneDomain(cleanup)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: projectDir, encoding: 'utf8' }).trim()
    git('config', 'user.email', 'phone-contract@example.invalid')
    git('config', 'user.name', 'Phone contract')
    git('checkout', '-q', '-b', 'fixture')
    writeFileSync(join(projectDir, 'readme.md'), 'one\n')
    git('add', 'readme.md')
    git('commit', '-qm', 'fixture')
    const phone = await connectPhone(domain, { transport })
    cleanup.push(phone.close)
    const clean = await phone.rpc('git.status', { projectId: 'p1' })
    expect(clean).toMatchObject({ branch: 'fixture', dirty: false, ahead: 0, behind: 0 })
    expect(clean).not.toHaveProperty('head')
    writeFileSync(join(projectDir, 'readme.md'), 'one\ntwo\n')
    writeFileSync(join(projectDir, 'extra.txt'), 'a\nb\nc\n')
    expect(await phone.rpc('git.status', { projectId: 'p1' })).toMatchObject({ branch: 'fixture', dirty: true, insertions: 4, deletions: 0, porcelain: expect.stringContaining('readme.md') })
    git('checkout', '-q', '--detach')
    expect(await phone.rpc('git.status', { projectId: 'p1' })).toMatchObject({ branch: null, head: git('rev-parse', '--short=7', 'HEAD') })
  })

  it('gives phones and controllers the same workspace files and Git', async () => {
    const { domain, projectDir } = phoneDomain(cleanup)
    const phone = await connectPhone(domain)
    writeFileSync(join(projectDir, 'readme.md'), 'hello')
    const listed = await phone.rpc<Array<{ name: string }>>('workspace.listDir', { projectId: 'p1', relativePath: '.' })
    expect(listed.map((e) => e.name)).toContain('readme.md')
    expect(await phone.rpc('git.status', { projectId: 'p1' })).toMatchObject({ isRepo: true })
    const controller = { ...domain.clientContext(), client: { clientSessionId: 'c', scopes: [...ALL_AUTH_SCOPES] } } as RpcContext
    const methods = ((await dispatchRpc('environment.descriptor', {}, controller)).result as ExecutionEnvironmentDescriptor).capabilities.methods
    for (const method of ['workspace.listDir', 'git.status', 'git.branches', 'git.mentionRefs']) expect(methods).toContain(method)
    expect((await dispatchRpc('git.status', { projectId: 'p1' }, controller)).result).toMatchObject({ isRepo: true })
  })

  it('refuses a worktree for a project that is not a repository with the node error code', async () => {
    const { domain, projectDir } = phoneDomain(cleanup)
    rmSync(join(projectDir, '.git'), { recursive: true, force: true })
    const phone = await connectPhone(domain)
    await expect(phone.rpc('git.worktreeActivate', { projectId: 'p1', baseBranch: 'HEAD', mode: 'detach' }))
      .rejects.toMatchObject({ code: 'failed_precondition' })
  })
})

describe('phone endpoint: projects', () => {
  it('opens a project into the window and edits its extra folders as deltas', async () => {
    const opened: string[] = []
    const updates: Array<{ path: string; input: unknown }> = []
    const { domain, projectDir } = phoneDomain(cleanup, {
      projectEdits: { update: (path, input) => { updates.push({ path, input }) }, opened: (path) => { opened.push(path) } },
    })
    const phone = await connectPhone(domain)
    const updated = await phone.rpc('project.update', { projectId: 'p1', addExtraDirs: ['/tmp/shared'] })
    expect(updated).toMatchObject({ projectId: 'p1' })
    expect(updates).toEqual([{ path: projectDir, input: expect.objectContaining({ addExtraDirs: ['/tmp/shared'] }) }])
    await expect(phone.rpc('project.open', { path: join(projectDir, 'missing-dir') })).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(opened).toEqual([])
  })
})
