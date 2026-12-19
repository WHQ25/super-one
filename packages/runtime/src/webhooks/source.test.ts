import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_WEBHOOK_HANDLER,
  isWebhookProjectDirectory,
  writeWebhookVerifierSource,
  readWebhookDirectory,
  writeWebhookSource,
} from './source'

const roots: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'webhook-source-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('webhook source directory', () => {
  it('writes a starter handler and does not write a config file', () => {
    const dir = tempDir()
    writeWebhookSource(dir)
    const read = readWebhookDirectory(dir)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.script).toBe(DEFAULT_WEBHOOK_HANDLER)
    expect(read.handlerFile.endsWith('handler.mjs')).toBe(true)
    expect(existsSync(join(dir, 'webhook.json'))).toBe(false)
  })

  it('prefers handler.mjs and does not overwrite an existing handler', () => {
    const dir = tempDir()
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'handler.js'), 'export default async function handle() { return { status: 201 } }\n')
    writeFileSync(join(dir, 'handler.mjs'), 'export default async function handle() { return { status: 202 } }\n')
    writeWebhookSource(dir, 'should not replace')
    const read = readWebhookDirectory(dir)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.script).toContain('status: 202')
    expect(readFileSync(join(dir, 'handler.js'), 'utf8')).toContain('status: 201')
  })

  it('refuses linked directories outside the project and linked verifier files', () => {
    const root = tempDir()
    const dir = join(root, 'hook')
    writeWebhookSource(dir)
    const outside = tempDir()
    symlinkSync(outside, join(root, 'redirect'), 'junction')
    expect(isWebhookProjectDirectory(root, dir)).toBe(true)
    expect(isWebhookProjectDirectory(root, join(root, 'redirect'))).toBe(false)
    const original = join(outside, 'private.mjs')
    writeFileSync(original, 'original')
    symlinkSync(original, join(dir, 'verifier.mjs'))
    expect(readWebhookDirectory(dir).ok).toBe(false)
    expect(() => writeWebhookVerifierSource(dir, 'replacement', true)).toThrow(/symlinks/)
    expect(readFileSync(original, 'utf8')).toBe('original')
  })

  it('rejects a missing directory and an empty handler', () => {
    const empty = tempDir()
    const missing = readWebhookDirectory(empty)
    expect(missing.ok).toBe(false)
    if (missing.ok) return
    expect(missing.error).toMatch(/handler/i)

    const dir = tempDir()
    writeFileSync(join(dir, 'handler.mjs'), '   \n')
    const emptyHandler = readWebhookDirectory(dir)
    expect(emptyHandler.ok).toBe(false)
    if (emptyHandler.ok) return
    expect(emptyHandler.error).toMatch(/empty/i)
  })
})
