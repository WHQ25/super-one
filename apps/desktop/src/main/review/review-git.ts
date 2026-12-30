import { spawn } from 'node:child_process'
import { join } from 'node:path'
import type { ReviewFileDiff } from '@superone/shared/review-types'
import { GIT_UTF8_PATHS_ARGS } from '@superone/runtime/git/run'
import { ensureShellPath } from '../shell-path'
import type { GitRepoInfo } from './git-private-snapshot'

export function privateEnv(repo: GitRepoInfo, dir: string) {
  return {
    GIT_INDEX_FILE: join(dir, 'index'),
    GIT_OBJECT_DIRECTORY: join(dir, 'objects'),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: repo.objectsDir,
  }
}

// Stream arbitrary-size blobs and diffs without execFile's output buffer limit.
export async function* gitStream(
  cwd: string, args: string[], env: Record<string, string> = {},
  input?: string, allowDifference = false,
): AsyncGenerator<Buffer> {
  await ensureShellPath()
  const child = spawn('git', [...GIT_UTF8_PATHS_ARGS, ...args], {
    cwd, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', ...env },
  })
  let error = ''
  child.stderr.on('data', (data) => { if (error.length < 1024) error += data })
  const done = new Promise<number | null>((resolve) => {
    child.once('error', (err) => { error = err.message; resolve(null) })
    child.once('close', resolve)
  })
  child.stdin.on('error', () => { /* early failure is reported by the exit status */ })
  child.stdin.end(input)
  try {
    for await (const chunk of child.stdout) yield chunk as Buffer
    const code = await done
    if (code !== 0 && !(allowDifference && code === 1)) throw new Error(error.trim() || 'Git failed')
  } finally {
    if (child.exitCode === null) child.kill()
    await done
  }
}

export async function gitOutput(...args: Parameters<typeof gitStream>): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of gitStream(...args)) chunks.push(chunk)
  return Buffer.concat(chunks).toString()
}

// With -z Git writes raw records first, followed by numstat records. Parse paths
// separately so tabs, newlines and the literal string " -> " stay unambiguous.
export function parseChanges(raw: string): ReviewFileDiff[] {
  const fields = raw.split('\0')
  const files = new Map<string, ReviewFileDiff>()
  let i = 0
  while (fields[i]?.startsWith(':')) {
    const [oldMode, newMode, before, after, kind] = fields[i++].slice(1).split(' ')
    const renamed = kind.startsWith('R')
    const oldPath = renamed ? fields[i++] : undefined
    const path = fields[i++]
    files.set(path, {
      path, oldPath, status: renamed ? 'renamed' : kind === 'A' ? 'added' : kind === 'D' ? 'deleted' : 'modified',
      additions: 0, deletions: 0, patch: '', source: 'git-snapshot',
      versions: { before: /^0+$/.test(before) ? null : before, after: /^0+$/.test(after) ? null : after, oldMode, newMode },
    })
  }
  while (fields[i]) {
    const row = fields[i++]
    const first = row.indexOf('\t')
    const second = row.indexOf('\t', first + 1)
    if (second < 0) throw new Error('Invalid review numstat')
    let path = row.slice(second + 1)
    if (!path) {
      i++ // old name in a rename
      path = fields[i++]
    }
    const file = files.get(path)
    if (!file) continue
    file.additions = Number(row.slice(0, first)) || 0
    file.deletions = Number(row.slice(first + 1, second)) || 0
    if (row.startsWith('-\t')) file.isBinary = true
  }
  return [...files.values()]
}

export const CHANGE_ARGS = ['--raw', '--numstat', '-z', '--no-abbrev', '--no-ext-diff', '--no-textconv', '-M']
