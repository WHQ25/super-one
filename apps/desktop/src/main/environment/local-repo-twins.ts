/**
 * Blobs of a node repository that this desktop already holds in a clone of the
 * same origin. A node project file whose git blob id a local clone can produce
 * does not have to cross the network: the id travels in a conditional
 * `workspace.readFile`, and the bytes come from the local object database once
 * the node confirms it.
 *
 * Only tracked content is offered. An ignored or untracked local file (an
 * `.env`) never has its hash sent to a node, and a clone on another branch or
 * with local edits simply fails to match.
 */
import { execFile, spawn } from 'node:child_process'
import { createWriteStream, rmSync } from 'node:fs'
import { finished } from 'node:stream/promises'
import { promisify } from 'node:util'
import { normalizeGitRemoteUrl, repoIdentityRemote } from '@superone/shared/git-remote-url'

const execFileAsync = promisify(execFile)

const BLOB_OID = /^[0-9a-f]{40}$/
/** `<mode> <oid> <stage>\t<path>` of a regular file at stage 0. */
const INDEX_ENTRY = /^100\d{3} ([0-9a-f]{40}) 0\t/
const MAX_FOLDERS_PROBED = 24
const MAX_TWINS = 3
const ORIGIN_TTL_MS = 5 * 60_000
const GIT_TIMEOUT_MS = 3_000
// Reads must not take the index lock an agent or the user's own git may want.
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1' }

export interface LocalBlobSource {
  /** Blob ids of `relativePath` that a local clone tracks. */
  candidates(relativePath: string): Promise<string[]>
  /** Write blob `oid` to `dest`; false when no local clone holds it. */
  write(oid: string, dest: string): Promise<boolean>
}

const origins = new Map<string, { at: number; origin: Promise<string | null> }>()

function originOf(folder: string): Promise<string | null> {
  const known = origins.get(folder)
  if (known && Date.now() - known.at < ORIGIN_TTL_MS) return known.origin
  const origin = execFileAsync('git', ['-C', folder, 'config', '--get', 'remote.origin.url'], { timeout: GIT_TIMEOUT_MS, env: GIT_ENV })
    .then(({ stdout }) => normalizeGitRemoteUrl(stdout))
    .catch(() => null)
  origins.set(folder, { at: Date.now(), origin })
  return origin
}

async function indexBlob(folder: string, relativePath: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', folder, 'ls-files', '-s', '--', relativePath], { timeout: GIT_TIMEOUT_MS, env: GIT_ENV })
    return INDEX_ENTRY.exec(stdout)?.[1] ?? null
  } catch {
    return null
  }
}

async function writeBlob(folder: string, oid: string, dest: string): Promise<boolean> {
  const out = createWriteStream(dest, { flags: 'wx', mode: 0o600 })
  const git = spawn('git', ['-C', folder, 'cat-file', 'blob', oid], { stdio: ['ignore', 'pipe', 'ignore'], env: GIT_ENV })
  // Either side failing must release the other, or the pair waits forever.
  out.once('error', () => git.kill())
  const exited = new Promise<boolean>((resolve) => {
    git.once('error', () => { out.destroy(); resolve(false) })
    git.once('close', (code) => resolve(code === 0))
  })
  const written = finished(out).then(() => true, () => false)
  git.stdout.pipe(out)
  const ok = (await Promise.all([exited, written])).every(Boolean)
  if (!ok) rmSync(dest, { force: true })
  return ok
}

/**
 * The checkouts among the first `folders` whose origin is the repository of
 * `repoIdentity` (`git:<origin url>`), in the order given.
 */
export async function localCheckoutsOf(repoIdentity: string | null | undefined, folders: string[]): Promise<string[]> {
  const remote = repoIdentityRemote(repoIdentity)
  if (!remote) return []
  const probed = await Promise.all(folders.slice(0, MAX_FOLDERS_PROBED).map(async (folder) => ((await originOf(folder)) === remote ? folder : null)))
  return probed.filter((folder): folder is string => folder !== null)
}

/**
 * The local clones among `folders` that share the origin of `repoIdentity`
 * (a node project's `git:<origin url>`), or null when there are none.
 */
export async function localRepoTwins(repoIdentity: string | null | undefined, folders: string[]): Promise<LocalBlobSource | null> {
  const twins = (await localCheckoutsOf(repoIdentity, folders)).slice(0, MAX_TWINS)
  if (!twins.length) return null
  return {
    async candidates(relativePath) {
      const found = await Promise.all(twins.map((folder) => indexBlob(folder, relativePath)))
      return [...new Set(found.filter((oid): oid is string => oid !== null))]
    },
    async write(oid, dest) {
      if (!BLOB_OID.test(oid)) return false
      for (const folder of twins) {
        if (await writeBlob(folder, oid, dest)) return true
      }
      return false
    },
  }
}

/** Forget remembered origins (tests). */
export function resetLocalRepoTwins(): void {
  origins.clear()
}
