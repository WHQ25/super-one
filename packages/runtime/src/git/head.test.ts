import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseGitHeadContent, readGitHeadBranch } from './head'

const dirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 's1-head-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('parseGitHeadContent', () => {
  it('parses branch refs, detached oids, and empty values', () => {
    expect(parseGitHeadContent('ref: refs/heads/feat/fast-branch\n')).toBe('feat/fast-branch')
    expect(parseGitHeadContent('ref: refs/tags/v1.0.0\n')).toBe('refs/tags/v1.0.0')
    expect(parseGitHeadContent('0123456789abcdef0123456789abcdef01234567\n')).toBe('HEAD')
    expect(parseGitHeadContent('')).toBeNull()
    expect(parseGitHeadContent('invalid')).toBeNull()
  })
})

describe('readGitHeadBranch', () => {
  it('reads branch from a standard .git directory', async () => {
    const repo = makeTempDir()
    mkdirSync(join(repo, '.git'))
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    expect(await readGitHeadBranch(repo)).toBe('main')
  })

  it('reads branch from a linked worktree .git file pointer', async () => {
    const repo = makeTempDir()
    const wt = makeTempDir()
    const gitDir = join(repo, '.git', 'worktrees', 'wt-1')
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/task/worktree\n')
    writeFileSync(join(wt, '.git'), `gitdir: ${gitDir}\n`)
    expect(await readGitHeadBranch(wt)).toBe('task/worktree')
  })

  it('returns HEAD for detached HEAD and null for non-git directory', async () => {
    const detached = makeTempDir()
    mkdirSync(join(detached, '.git'))
    writeFileSync(join(detached, '.git', 'HEAD'), 'a'.repeat(40) + '\n')
    expect(await readGitHeadBranch(detached)).toBe('HEAD')

    const plain = makeTempDir()
    expect(await readGitHeadBranch(plain)).toBeNull()
  })
})
