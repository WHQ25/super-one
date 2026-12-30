import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const HEX_OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i

export function parseGitHeadContent(raw: string): string | null {
  const head = raw.trim()
  if (!head) return null
  if (head.startsWith('ref:')) {
    const ref = head.slice(4).trim()
    if (!ref) return null
    return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref
  }
  if (HEX_OID.test(head)) return 'HEAD'
  return null
}

async function resolveGitDir(folderPath: string): Promise<string | null> {
  const dotGit = join(folderPath, '.git')
  const info = await stat(dotGit).catch(() => null)
  if (!info) return null
  if (info.isDirectory()) return dotGit
  if (!info.isFile()) return null
  const content = await readFile(dotGit, 'utf-8').catch(() => '')
  const match = content.match(/^gitdir:\s*(.+)$/m)
  if (!match?.[1]) return null
  return resolve(folderPath, match[1].trim())
}

export async function readGitHeadBranch(folderPath: string): Promise<string | null> {
  const gitDir = await resolveGitDir(folderPath)
  if (!gitDir) return null
  const content = await readFile(join(gitDir, 'HEAD'), 'utf-8').catch(() => '')
  return parseGitHeadContent(content)
}
