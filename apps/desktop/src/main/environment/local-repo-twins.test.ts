import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localRepoTwins, resetLocalRepoTwins } from './local-repo-twins'

let root: string
let clone: string

function git(args: string[]): string {
  return execFileSync('git', ['-C', clone, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

beforeEach(() => {
  resetLocalRepoTwins()
  root = mkdtempSync(join(tmpdir(), 'twins-'))
  clone = join(root, 'clone')
  execFileSync('git', ['init', '-q', clone])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Test'])
  git(['remote', 'add', 'origin', 'git@github.com:Owner/Repo.git'])
  writeFileSync(join(clone, 'tracked.txt'), 'tracked content\n')
  writeFileSync(join(clone, '.env'), 'SECRET=1\n')
  git(['add', 'tracked.txt'])
  git(['commit', '-q', '-m', 'init'])
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('localRepoTwins', () => {
  it('matches a clone by origin however each machine spells the URL', async () => {
    expect(await localRepoTwins('git:https://github.com/owner/repo', [clone])).not.toBeNull()
    expect(await localRepoTwins('git:https://github.com/owner/other', [clone])).toBeNull()
    expect(await localRepoTwins('gitdir:/work/repo/.git', [clone])).toBeNull()
    expect(await localRepoTwins(null, [clone])).toBeNull()
  })

  it('offers the blob id of a tracked file and never of an untracked one', async () => {
    const twins = (await localRepoTwins('git:https://github.com/owner/repo', [clone]))!
    expect(await twins.candidates('tracked.txt')).toEqual([git(['hash-object', 'tracked.txt'])])
    expect(await twins.candidates('.env')).toEqual([])
    expect(await twins.candidates('../outside.txt')).toEqual([])
  })

  it('keeps offering the committed blob while the working copy has local edits', async () => {
    const committed = git(['hash-object', 'tracked.txt'])
    writeFileSync(join(clone, 'tracked.txt'), 'edited locally\n')
    const twins = (await localRepoTwins('git:https://github.com/owner/repo', [clone]))!
    expect(await twins.candidates('tracked.txt')).toEqual([committed])
  })

  it('writes a blob the clone holds, and nothing for one it does not', async () => {
    const twins = (await localRepoTwins('git:https://github.com/owner/repo', [clone]))!
    const dest = join(root, 'out.part')
    expect(await twins.write(git(['hash-object', 'tracked.txt']), dest)).toBe(true)
    expect(readFileSync(dest, 'utf8')).toBe('tracked content\n')

    const absent = join(root, 'absent.part')
    expect(await twins.write('0123456789abcdef0123456789abcdef01234567', absent)).toBe(false)
    expect(await twins.write('--batch', absent)).toBe(false)
    expect(() => readFileSync(absent)).toThrow()
  })
})
