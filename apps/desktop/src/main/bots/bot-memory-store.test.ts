import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { home, sessionBot } = vi.hoisted(() => ({ home: { path: '' }, sessionBot: vi.fn() }))
vi.mock('../superone-home', () => ({ superoneHome: () => home.path }))
vi.mock('./bot-service', () => ({ getBotService: () => ({ sessionBot }) }))

import { memoryStoreForSession } from './bot-memory-store'

const note = { domain: 'github.com', topic: 'login', description: 'Sign in', content: 'Use the passkey.' }

beforeEach(() => { home.path = mkdtempSync(join(tmpdir(), 'bot-store-')); sessionBot.mockReset() })
afterEach(() => { rmSync(home.path, { recursive: true, force: true }) })

describe('memoryStoreForSession', () => {
  it('uses the machine store for an ordinary session', async () => {
    sessionBot.mockReturnValue(null)
    await memoryStoreForSession({ sessionId: 's', projectPath: '/work/app' }).write('browser', { ...note, scope: 'global' })
    expect(existsSync(join(home.path, 'browser/memory/github.com/login.md'))).toBe(true)
  })

  it('uses the bot folder for every session of a bot, scoped by checkout', async () => {
    const botHome = join(home.path, 'bots/b1')
    sessionBot.mockReturnValue({ bot: { homePath: botHome }, role: 'work' })
    await memoryStoreForSession({ sessionId: 'w', projectPath: botHome, cwd: botHome }).write('browser', note)
    expect(readFileSync(join(botHome, 'memory/browser/github.com/login.md'), 'utf8')).toContain('passkey')
    await memoryStoreForSession({ sessionId: 'w', projectPath: botHome, cwd: join(botHome, 'projects/repo-key/c1') }).write('browser', note)
    expect(existsSync(join(botHome, 'memory/projects/repo-key/browser/github.com/login.md'))).toBe(true)
    expect(existsSync(join(home.path, 'browser'))).toBe(false)
  })
})
