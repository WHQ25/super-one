import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseAgentConfig } from '../server/rpc-automations'
import { AutomationService } from './service'
import { resolveAutomationWorktree } from './worktree'
import type { AutomationRecord, AutomationStore } from './store'
import type { SessionRuntime } from '../session/session-runtime'

const tempDirs: string[] = []
const prevHome = process.env.HOME

function makeTempRepo(): { repoDir: string; homeDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'superone-auto-wt-'))
  tempDirs.push(root)
  const homeDir = join(root, 'home')
  const repoDir = join(root, 'repo')
  process.env.HOME = homeDir
  execFileSync('git', ['init', '-b', 'main', repoDir], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test'], { stdio: 'pipe' })
  writeFileSync(join(repoDir, 'README.md'), 'hello\n')
  execFileSync('git', ['-C', repoDir, 'add', '.'], { stdio: 'pipe' })
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'pipe' })
  return { repoDir, homeDir }
}

afterEach(() => {
  process.env.HOME = prevHome
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('parseAgentConfig worktree support', () => {
  it('parses and normalizes worktree selection across all harness types', () => {
    const claude = parseAgentConfig({
      type: 'claude',
      model: 'claude-sonnet-4-6',
      worktree: {
        kind: 'create',
        baseBranch: 'main',
        mode: 'branch',
        branchName: 'nightly-review',
        carryLocalChanges: true,
      },
    })
    expect(claude).toMatchObject({
      type: 'claude',
      worktree: {
        kind: 'create',
        baseBranch: 'main',
        mode: 'branch',
        branchName: 'nightly-review',
        carryLocalChanges: true,
      },
    })

    const codex = parseAgentConfig({
      type: 'codex',
      worktree: {
        kind: 'existing',
        path: 'remote:node-1:/srv/worktrees/feat-a',
        branch: 'feat-a',
      },
    })
    expect(codex).toMatchObject({
      type: 'codex',
      worktree: {
        kind: 'existing',
        path: '/srv/worktrees/feat-a',
        branch: 'feat-a',
      },
    })

    const invalid = parseAgentConfig({
      type: 'opencode',
      worktree: { kind: 'create', baseBranch: '' },
    })
    expect(invalid).toEqual({ type: 'opencode' })
  })
})

describe('resolveAutomationWorktree', () => {
  it('returns projectPath directly for undefined or local selection', async () => {
    const { repoDir } = makeTempRepo()
    expect(await resolveAutomationWorktree(repoDir, undefined)).toEqual({
      cwd: repoDir,
      isWorktree: false,
      worktreePath: null,
      gitBranch: null,
    })
    expect(await resolveAutomationWorktree(repoDir, { kind: 'local' })).toEqual({
      cwd: repoDir,
      isWorktree: false,
      worktreePath: null,
      gitBranch: null,
    })
  })

  it('creates fresh detached and branch worktrees and avoids branch collisions on recurring runs', async () => {
    const { repoDir } = makeTempRepo()

    const detached = await resolveAutomationWorktree(repoDir, {
      kind: 'create',
      baseBranch: 'main',
      mode: 'detach',
      branchName: '',
      carryLocalChanges: false,
    })
    expect(detached.isWorktree).toBe(true)
    expect(detached.cwd).not.toBe(repoDir)
    expect(existsSync(detached.cwd)).toBe(true)
    expect(detached.gitBranch).toBeNull()

    const firstBranch = await resolveAutomationWorktree(
      repoDir,
      {
        kind: 'create',
        baseBranch: 'main',
        mode: 'branch',
        branchName: 'nightly-audit',
        carryLocalChanges: false,
      },
      { automationName: 'Nightly Audit' },
    )
    expect(firstBranch.isWorktree).toBe(true)
    expect(firstBranch.gitBranch).toBe('nightly-audit')
    expect(existsSync(firstBranch.cwd)).toBe(true)

    const secondBranch = await resolveAutomationWorktree(
      repoDir,
      {
        kind: 'create',
        baseBranch: 'main',
        mode: 'branch',
        branchName: 'nightly-audit',
        carryLocalChanges: false,
      },
      { automationName: 'Nightly Audit' },
    )
    expect(secondBranch.isWorktree).toBe(true)
    expect(secondBranch.gitBranch).not.toBe('nightly-audit')
    expect(secondBranch.gitBranch).toMatch(/^nightly-audit-/)
    expect(existsSync(secondBranch.cwd)).toBe(true)

    const autoNamed = await resolveAutomationWorktree(
      repoDir,
      {
        kind: 'create',
        baseBranch: 'main',
        mode: 'branch',
        branchName: '',
        carryLocalChanges: false,
      },
      { automationName: 'Daily Check' },
    )
    expect(autoNamed.isWorktree).toBe(true)
    expect(autoNamed.gitBranch).toMatch(/^auto\/daily-check-/)
  })

  it('resolves existing worktree and fails cleanly if path is missing', async () => {
    const { repoDir } = makeTempRepo()
    const created = await resolveAutomationWorktree(repoDir, {
      kind: 'create',
      baseBranch: 'main',
      mode: 'branch',
      branchName: 'existing-wt',
      carryLocalChanges: false,
    })

    const resolved = await resolveAutomationWorktree(repoDir, {
      kind: 'existing',
      path: created.cwd,
    })
    expect(resolved).toEqual({
      cwd: created.cwd,
      isWorktree: true,
      worktreePath: created.cwd,
      gitBranch: 'existing-wt',
    })

    await expect(
      resolveAutomationWorktree(repoDir, {
        kind: 'existing',
        path: join(repoDir, 'does-not-exist'),
      }),
    ).rejects.toThrow(/does not exist/i)
  })
})

describe('AutomationService worktree execution', () => {
  it('spawns the automation session in the resolved worktree cwd', async () => {
    const { repoDir } = makeTempRepo()
    const record: AutomationRecord = {
      id: 'auto-wt-1',
      projectId: 'proj-1',
      projectPath: repoDir,
      name: 'Detached Check',
      prompt: 'Check tests',
      agentConfig: {
        type: 'claude',
        worktree: {
          kind: 'create',
          baseBranch: 'main',
          mode: 'detach',
          branchName: '',
          carryLocalChanges: false,
        },
      },
      schedule: { type: 'recurring', preset: 'daily', cron: '0 9 * * *', timeOfDay: '09:00' },
      enabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    const createSpy = vi.fn((input: { cwd?: string | null }) => ({
      sessionId: 'sess-wt-1',
      cwd: input.cwd ?? null,
      status: 'idle',
    }))
    const sendSpy = vi.fn(async () => {})
    const getSpy = vi.fn(() => ({ sessionId: 'sess-wt-1', status: 'idle' }))

    const store = {
      get: () => record,
      listDue: () => [],
      refreshAllNextRunAt: () => {},
      updateRunStatus: vi.fn(),
      update: vi.fn(),
    } as unknown as AutomationStore

    const sessions = {
      create: createSpy,
      sendWithoutLease: sendSpy,
      get: getSpy,
      list: () => [],
    } as unknown as SessionRuntime

    const service = new AutomationService({
      store,
      sessions,
      resolveProjectPath: () => repoDir,
      log: { info: () => {}, error: () => {} },
    })
    ;(service as unknown as { stopped: boolean }).stopped = false

    const result = await service.runNow(record.id)
    expect(result.status).toBe('completed')
    expect(createSpy).toHaveBeenCalledTimes(1)
    const createdCwd = createSpy.mock.calls[0]?.[0]?.cwd
    expect(createdCwd).toBeTruthy()
    expect(createdCwd).not.toBe(repoDir)
    expect(existsSync(createdCwd!)).toBe(true)
  })
})
