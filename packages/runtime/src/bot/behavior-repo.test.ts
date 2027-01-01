import { execFileSync } from 'node:child_process'
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as isoGit from 'isomorphic-git'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildBehaviorRebasePrompt,
  deployBehaviorRepo,
  ensureActionsRepo,
  ensureBehaviorRepo,
  getBehaviorGitBackend,
  getBehaviorRepoStatus,
  removeBehaviorTreeForce,
  resolveActionRevisionCommit,
  resolveActionsRuntimeDir,
  resolveBehaviorRefDir,
  resolveBehaviorRuntimeDir,
  rollbackBehaviorRepo,
  setBehaviorGitBackendForTests,
  setVerifiedDefaultRef,
  type BehaviorGitBackend,
} from './behavior-repo'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) }
})

const tempDirs: string[] = []

afterEach(() => {
  setBehaviorGitBackendForTests(null)
  for (const dir of tempDirs.splice(0)) removeBehaviorTreeForce(dir)
})

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'superone-behavior-repo-'))
  tempDirs.push(dir)
  return dir
}

describe.each(['system', 'isomorphic'] as const)('behavior-repo (%s backend)', (backend: BehaviorGitBackend) => {
  beforeEach(() => {
    setBehaviorGitBackendForTests(backend)
  })

  it('forks main from upstream on fresh bot and isolates draft from deployed runtime', async () => {
    expect(await getBehaviorGitBackend()).toBe(backend)
    const home = makeTempDir()
    const v1 = { 'pipeline.json': '{"message":["a"],"session_settled":[]}\n', 'a/index.ts': 'export const v = 1\n' }
    const init = await ensureBehaviorRepo(home, v1)
    expect(init.mainCommit).toBe(init.upstreamCommit)
    expect(init.deployedCommit).toBe(init.mainCommit)

    const initialStatus = await getBehaviorRepoStatus(init.behaviorsDir, 'custom')
    expect(initialStatus.dirty).toBe(false)
    expect(initialStatus.undeployedChanges).toBe(false)
    expect(initialStatus.hasUpstreamUpdate).toBe(false)
    expect(initialStatus.revisions.length).toBe(1)
    expect(initialStatus.revisions[0]?.isDeployed).toBe(true)

    writeFileSync(join(init.behaviorsDir, 'a/index.ts'), 'export const v = 2\n', 'utf8')
    const dirtyStatus = await getBehaviorRepoStatus(init.behaviorsDir, 'custom')
    expect(dirtyStatus.dirty).toBe(true)
    expect(dirtyStatus.undeployedChanges).toBe(true)

    const deployedRuntime = await resolveBehaviorRuntimeDir(home, 'custom')
    expect(readFileSync(join(deployedRuntime, 'a/index.ts'), 'utf8')).toBe('export const v = 1\n')

    const deployed = await deployBehaviorRepo(init.behaviorsDir, 'Custom v2')
    expect(deployed.committed).toBe(true)
    const afterDeploy = await getBehaviorRepoStatus(init.behaviorsDir, 'custom')
    expect(afterDeploy.dirty).toBe(false)
    expect(afterDeploy.undeployedChanges).toBe(false)
    expect(afterDeploy.revisions.length).toBe(2)

    const updatedRuntime = await resolveBehaviorRuntimeDir(home, 'custom')
    expect(readFileSync(join(updatedRuntime, 'a/index.ts'), 'utf8')).toBe('export const v = 2\n')

    await rollbackBehaviorRepo(init.behaviorsDir, init.mainCommit)
    const rolledBackRuntime = await resolveBehaviorRuntimeDir(home, 'custom')
    expect(readFileSync(join(rolledBackRuntime, 'a/index.ts'), 'utf8')).toBe('export const v = 1\n')
    expect(readFileSync(join(init.behaviorsDir, 'a/index.ts'), 'utf8')).toBe('export const v = 2\n')
    const afterRollback = await getBehaviorRepoStatus(init.behaviorsDir, 'custom')
    expect(afterRollback.undeployedChanges).toBe(true)
  })

  it('advances upstream without touching working tree and runs upstream in default mode', async () => {
    const home = makeTempDir()
    const v1 = { 'pipeline.json': '{"message":["a"],"session_settled":[]}\n', 'a/index.ts': 'export const v = 1\n' }
    const v2 = { 'pipeline.json': '{"message":["a"],"session_settled":[]}\n', 'a/index.ts': 'export const v = 99\n' }
    const first = await ensureBehaviorRepo(home, v1)
    const second = await ensureBehaviorRepo(home, v2)

    expect(second.upstreamCommit).not.toBe(first.upstreamCommit)
    expect(second.mainCommit).toBe(first.mainCommit)
    expect(readFileSync(join(first.behaviorsDir, 'a/index.ts'), 'utf8')).toBe('export const v = 1\n')

    const status = await getBehaviorRepoStatus(first.behaviorsDir, 'default')
    expect(status.hasUpstreamUpdate).toBe(true)
    expect(status.upstreamBehindCount).toBe(1)

    const beforeVerifyRuntime = await resolveBehaviorRuntimeDir(home, 'default')
    expect(readFileSync(join(beforeVerifyRuntime, 'a/index.ts'), 'utf8')).toBe('export const v = 1\n')

    await setVerifiedDefaultRef(first.behaviorsDir, second.upstreamCommit)
    const defaultRuntime = await resolveBehaviorRuntimeDir(home, 'default')
    expect(readFileSync(join(defaultRuntime, 'a/index.ts'), 'utf8')).toBe('export const v = 99\n')

    const prompt = await buildBehaviorRebasePrompt(first.behaviorsDir)
    expect(prompt).toContain('<superone-behaviors-rebase>')
    expect(prompt).toContain(first.mainCommit)
    expect(prompt).toContain('Commits ahead on upstream: 1')
  })

  it('imports pre-existing behaviors without overwriting on migration', async () => {
    const home = makeTempDir()
    const behaviorsDir = join(home, 'behaviors')
    mkdirSync(join(behaviorsDir, 'custom'), { recursive: true })
    writeFileSync(join(behaviorsDir, 'pipeline.json'), '{"message":["custom"],"session_settled":[]}\n', 'utf8')
    writeFileSync(join(behaviorsDir, 'custom/index.ts'), 'export const legacy = true\n', 'utf8')

    const res = await ensureBehaviorRepo(home, { 'pipeline.json': '{"message":["topic"],"session_settled":[]}\n' })
    expect(res.mainCommit).not.toBe(res.upstreamCommit)
    expect(res.deployedCommit).toBe(res.upstreamCommit)
    expect(readFileSync(join(behaviorsDir, 'custom/index.ts'), 'utf8')).toBe('export const legacy = true\n')

    const status = await getBehaviorRepoStatus(behaviorsDir, 'custom')
    expect(status.hasUpstreamUpdate).toBe(true)
  })

  it('locks materialized snapshots read-only and auto-rebuilds tampered or legacy caches', async () => {
    const home = makeTempDir()
    const v1 = { 'pipeline.json': '{"message":["a"],"session_settled":[]}\n', 'a/index.ts': 'export const v = 1\n' }
    const init = await ensureBehaviorRepo(home, v1)

    const upstreamDir = await resolveBehaviorRuntimeDir(home, 'default')
    const revisionDir = await resolveBehaviorRefDir(home, { kind: 'revision', hash: init.mainCommit })
    expect(() => writeFileSync(join(upstreamDir, 'a/index.ts'), 'tampered\n', 'utf8')).toThrow()
    expect(() => writeFileSync(join(revisionDir, 'extra.ts'), 'evil\n', 'utf8')).toThrow()

    chmodSync(upstreamDir, 0o755)
    chmodSync(join(upstreamDir, 'a'), 0o755)
    chmodSync(join(upstreamDir, 'a/index.ts'), 0o644)
    writeFileSync(join(upstreamDir, 'a/index.ts'), 'tampered\n', 'utf8')
    writeFileSync(join(upstreamDir, 'extra.ts'), 'injected\n', 'utf8')

    const rebuiltUpstream = await resolveBehaviorRuntimeDir(home, 'default')
    expect(readFileSync(join(rebuiltUpstream, 'a/index.ts'), 'utf8')).toBe('export const v = 1\n')
    expect(() => readFileSync(join(rebuiltUpstream, 'extra.ts'), 'utf8')).toThrow()
    expect(() => writeFileSync(join(rebuiltUpstream, 'a/index.ts'), 'tampered-again\n', 'utf8')).toThrow()

    chmodSync(revisionDir, 0o755)
    chmodSync(join(revisionDir, '.ready'), 0o644)
    writeFileSync(join(revisionDir, '.ready'), `${init.mainCommit}\n`, 'utf8')

    const rebuiltRevision = await resolveBehaviorRefDir(home, { kind: 'revision', hash: init.mainCommit })
    expect(readFileSync(join(rebuiltRevision, 'a/index.ts'), 'utf8')).toBe('export const v = 1\n')
    expect(() => writeFileSync(join(rebuiltRevision, 'a/index.ts'), 'tampered-rev\n', 'utf8')).toThrow()
  })

  it('initializes plain actions/.git, returns live workspace when unpinned, and materializes read-only snapshots by git tag/commit', async () => {
    const home = makeTempDir()
    const { actionsDir } = await ensureActionsRepo(home)
    expect(existsSync(join(actionsDir, '.git'))).toBe(true)
    expect(await resolveActionsRuntimeDir(home)).toBe(actionsDir)

    writeFileSync(join(actionsDir, 'greet.ts'), 'export async function run() { return "v1" }\n', 'utf8')
    let v1Hash: string
    if (backend === 'system') {
      const git = (args: string[]) => execFileSync('git', args, {
        cwd: actionsDir,
        encoding: 'utf8',
        env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@local', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@local' },
      }).trim()
      git(['add', '-A'])
      git(['commit', '-m', 'Add greet v1'])
      git(['tag', 'v1'])
      v1Hash = git(['rev-parse', 'HEAD'])
    } else {
      await isoGit.add({ fs, dir: actionsDir, filepath: 'greet.ts' })
      v1Hash = await isoGit.commit({
        fs,
        dir: actionsDir,
        message: 'Add greet v1',
        author: { name: 'Test', email: 't@local', timestamp: Math.floor(Date.now() / 1000), timezoneOffset: 0 },
      })
      await isoGit.tag({ fs, dir: actionsDir, ref: 'v1', object: v1Hash })
    }

    writeFileSync(join(actionsDir, 'greet.ts'), 'export async function run() { return "v2-uncommitted" }\n', 'utf8')

    expect(readFileSync(join(await resolveActionsRuntimeDir(home), 'greet.ts'), 'utf8')).toContain('v2-uncommitted')
    const pinnedDir = await resolveActionsRuntimeDir(home, 'v1')
    expect(pinnedDir).not.toBe(actionsDir)
    expect(readFileSync(join(pinnedDir, 'greet.ts'), 'utf8')).toContain('v1')
    expect(() => writeFileSync(join(pinnedDir, 'greet.ts'), 'tampered', 'utf8')).toThrow()

    expect(await resolveActionRevisionCommit(home, 'v1')).toBe(v1Hash)
    expect(await resolveActionRevisionCommit(home, v1Hash.slice(0, 7))).toBe(v1Hash)
    await expect(resolveActionRevisionCommit(home, '--exec=bad')).rejects.toThrow('Invalid actionsRevision')
    await expect(resolveActionRevisionCommit(home, 'v999')).rejects.toThrow('not found')
  })

  it('runs no Git process for repeated events until a ref or the templates change', async () => {
    const home = makeTempDir()
    const v1 = { 'pipeline.json': '{}\n', 'a/index.ts': 'export const v = 1\n' }
    await ensureBehaviorRepo(home, v1)
    const first = await ensureBehaviorRepo(home, v1)
    const runtimeDir = await resolveBehaviorRuntimeDir(home, 'custom')

    vi.mocked(execFileSync).mockClear()
    expect(await ensureBehaviorRepo(home, { ...v1 })).toEqual(first)
    expect(await resolveBehaviorRuntimeDir(home, 'custom')).toBe(runtimeDir)
    expect(execFileSync).not.toHaveBeenCalled()

    const updated = await ensureBehaviorRepo(home, { ...v1, 'a/index.ts': 'export const v = 2\n' })
    expect(updated.upstreamCommit).not.toBe(first.upstreamCommit)
    expect(updated.deployedCommit).toBe(first.deployedCommit)
  })

  it('sees refs that another process moves, packs, or deletes', async () => {
    const home = makeTempDir()
    const v1 = { 'pipeline.json': '{}\n', 'a/index.ts': 'export const v = 1\n' }
    const { behaviorsDir, upstreamCommit } = await ensureBehaviorRepo(home, v1)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: behaviorsDir, encoding: 'utf8' }).trim()
    const runtimeSource = async () => {
      await ensureBehaviorRepo(home, v1)
      return readFileSync(join(await resolveBehaviorRuntimeDir(home, 'custom'), 'a/index.ts'), 'utf8')
    }
    expect(await runtimeSource()).toBe('export const v = 1\n')

    writeFileSync(join(behaviorsDir, 'a/index.ts'), 'export const v = 2\n', 'utf8')
    git('add', '-A')
    git('-c', 'user.name=Agent', '-c', 'user.email=agent@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Agent edit')
    const agentCommit = git('rev-parse', 'HEAD')
    expect((await ensureBehaviorRepo(home, v1)).mainCommit).toBe(agentCommit)
    expect(await runtimeSource()).toBe('export const v = 1\n')

    git('update-ref', 'refs/heads/deployed', agentCommit)
    expect(await runtimeSource()).toBe('export const v = 2\n')
    git('pack-refs', '--all')
    expect(await runtimeSource()).toBe('export const v = 2\n')
    git('update-ref', 'refs/heads/deployed', upstreamCommit)
    expect(await runtimeSource()).toBe('export const v = 1\n')

    git('update-ref', 'refs/heads/upstream', agentCommit)
    const resynced = await ensureBehaviorRepo(home, v1)
    expect(git('rev-parse', `${resynced.upstreamCommit}^{tree}`)).toBe(git('rev-parse', `${upstreamCommit}^{tree}`))

    git('update-ref', '-d', 'refs/heads/deployed')
    expect((await ensureBehaviorRepo(home, v1)).deployedCommit).toBe(resynced.upstreamCommit)
  })
})

describe('behavior-repo cross-backend interoperability', () => {
  it('reads repositories written by isomorphic-git seamlessly from system git and vice versa', async () => {
    const home = makeTempDir()
    setBehaviorGitBackendForTests('isomorphic')
    const init = await ensureBehaviorRepo(home, { 'pipeline.json': '{"message":["a"],"session_settled":[]}\n', 'a/index.ts': 'export const v = 1\n' })
    writeFileSync(join(init.behaviorsDir, 'a/index.ts'), 'export const v = 2\n', 'utf8')
    const deployed = await deployBehaviorRepo(init.behaviorsDir, 'Iso deploy')

    setBehaviorGitBackendForTests('system')
    const statusFromSystem = await getBehaviorRepoStatus(init.behaviorsDir, 'custom')
    expect(statusFromSystem.deployedCommit).toBe(deployed.commitHash)
    expect(statusFromSystem.dirty).toBe(false)
    expect(statusFromSystem.revisions.length).toBe(2)

    await rollbackBehaviorRepo(init.behaviorsDir, init.mainCommit)
    setBehaviorGitBackendForTests('isomorphic')
    const runtimeAfterRollback = await resolveBehaviorRuntimeDir(home, 'custom')
    expect(readFileSync(join(runtimeAfterRollback, 'a/index.ts'), 'utf8')).toBe('export const v = 1\n')
  })
})
