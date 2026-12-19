import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { MAX_WEBHOOK_SCRIPT_CHARS } from './types'

export const WEBHOOK_HANDLER_FILES = ['handler.mjs', 'handler.js', 'handler.ts'] as const
export const WEBHOOK_VERIFIER_FILES = ['verifier.mjs', 'verifier.js', 'verifier.ts'] as const

export const DEFAULT_WEBHOOK_HANDLER = `export default async function handle(req, ctx) {
  for (const target of ctx.targets) {
    if (target.enabled) {
      await ctx.trigger(target.key, {
        summary: \`\${req.method} \${req.path}\`,
        payload: req.json ?? req.rawBody,
      })
    }
  }
  return { status: 202, body: { ok: true } }
}
`

export type WebhookDirectoryRead =
  | {
      ok: true
      script: string
      handlerFile: string
      verifierScript?: string
      verifierFile?: string
    }
  | {
      ok: false
      error: string
      handlerFile?: string
    }

export function isWebhookProjectDirectory(root: string, directory: string): boolean {
  try {
    const rel = relative(realpathSync(root), realpathSync(directory))
    return !!rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
  } catch {
    return false
  }
}

function findSourceFile(directory: string, names: readonly string[]): string | null {
  for (const name of names) {
    const file = join(directory, name)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) continue
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Webhook scripts must be regular files without symlinks or hard links.')
    if (stat.size > MAX_WEBHOOK_SCRIPT_CHARS * 4) throw new Error('Webhook script is too large.')
    return file
  }
  return null
}

export function findWebhookHandler(directory: string): string | null {
  return findSourceFile(directory, WEBHOOK_HANDLER_FILES)
}

export function findWebhookVerifier(directory: string): string | null {
  return findSourceFile(directory, WEBHOOK_VERIFIER_FILES)
}

/** Keep an unreadable script from breaking the entire webhook list. */
export function readWebhookDirectory(directory: string): WebhookDirectoryRead {
  try {
    return readSourceFiles(directory)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Could not read webhook scripts.' }
  }
}

function readSourceFiles(directory: string): WebhookDirectoryRead {
  const handlerFile = findWebhookHandler(directory)
  if (!handlerFile) {
    return {
      ok: false,
      error: `Webhook directory must contain one of ${WEBHOOK_HANDLER_FILES.join(', ')}.`,
    }
  }
  const script = readFileSync(handlerFile, 'utf8')
  if (!script.trim()) return { ok: false, error: 'Webhook handler is empty.', handlerFile }
  if (script.length > MAX_WEBHOOK_SCRIPT_CHARS) {
    return { ok: false, error: `Webhook handler exceeds ${MAX_WEBHOOK_SCRIPT_CHARS} characters.`, handlerFile }
  }
  const verifierFile = findWebhookVerifier(directory)
  let verifierScript: string | undefined
  if (verifierFile) {
    const rawVerifier = readFileSync(verifierFile, 'utf8')
    if (rawVerifier.length > MAX_WEBHOOK_SCRIPT_CHARS) {
      return { ok: false, error: `Webhook verifier exceeds ${MAX_WEBHOOK_SCRIPT_CHARS} characters.`, handlerFile }
    }
    verifierScript = rawVerifier
  }
  return {
    ok: true,
    script,
    handlerFile,
    ...(verifierFile ? { verifierFile, verifierScript } : {}),
  }
}

/** Write handler.mjs when the directory has no handler yet, or overwrite when requested. */
export function writeWebhookSource(directory: string, script?: string, overwrite = false): string {
  mkdirSync(directory, { recursive: true })
  const existing = findWebhookHandler(directory)
  if (existing && !overwrite) return existing
  const handler = existing ?? join(directory, 'handler.mjs')
  writeFileSync(handler, script?.trim() ? script : DEFAULT_WEBHOOK_HANDLER, 'utf8')
  return handler
}

export function writeWebhookVerifierSource(directory: string, script: string, overwrite = false): string {
  mkdirSync(directory, { recursive: true })
  const existing = findWebhookVerifier(directory)
  if (existing && !overwrite) return existing
  const verifier = existing ?? join(directory, 'verifier.mjs')
  if (!script.trim()) throw new Error('Webhook verifier is empty.')
  writeFileSync(verifier, script, 'utf8')
  return verifier
}
