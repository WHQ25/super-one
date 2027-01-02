import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function ensurePrivateDir(path: string, mode = 0o700): void {
  mkdirSync(path, { recursive: true, mode })
  try {
    chmodSync(path, mode)
  } catch {
    /* best-effort on platforms without chmod semantics */
  }
}

/** Write a file only this user can read, one that existed with wider access included. */
export function writeSecretFile(path: string, content: string): void {
  ensurePrivateDir(dirname(path))
  writeFileSync(path, content, { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(path, 0o600)
  } catch {
    /* ignore */
  }
}
