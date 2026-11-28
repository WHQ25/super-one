import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { botHomePath, botUserFile, createBotHome, DEFAULT_USER_MD, trashBotHome } from './bot-home'

let root: string

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'bot-home-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('bot home', () => {
  it('creates the home, memory, bot.json, SOUL.md and the shared USER.md', () => {
    const home = createBotHome(root, 'b1', { definition: { name: 'A' }, soul: '# Soul\n' })
    expect(home).toBe(join(root, 'bots', 'b1'))
    expect(JSON.parse(readFileSync(join(home, 'bot.json'), 'utf8'))).toEqual({ name: 'A' })
    expect(readFileSync(join(home, 'SOUL.md'), 'utf8')).toBe('# Soul\n')
    expect(existsSync(join(home, 'memory'))).toBe(true)
    expect(readFileSync(botUserFile(root), 'utf8')).toBe(DEFAULT_USER_MD)
    expect(existsSync(join(home, 'CLAUDE.md'))).toBe(false)
    expect(existsSync(join(home, 'AGENTS.md'))).toBe(false)
  })

  it('never rewrites an existing soul or USER.md', () => {
    createBotHome(root, 'b1', { definition: {}, soul: 'first' })
    writeFileSync(botUserFile(root), 'mine', 'utf8')
    createBotHome(root, 'b1', { definition: { v: 2 }, soul: 'second' })
    expect(readFileSync(join(root, 'bots', 'b1', 'SOUL.md'), 'utf8')).toBe('first\n')
    expect(readFileSync(botUserFile(root), 'utf8')).toBe('mine')
  })

  it('moves a home to the trash', () => {
    createBotHome(root, 'b1', { definition: {} })
    const target = trashBotHome(root, 'b1', 42)
    expect(target).toBe(join(root, 'bots', '.trash', 'b1-42'))
    expect(existsSync(join(root, 'bots', 'b1'))).toBe(false)
    expect(trashBotHome(root, 'b1')).toBeNull()
  })

  it('refuses ids that escape the bots folder', () => {
    expect(() => botHomePath(root, '../x')).toThrow('Invalid bot id')
    expect(() => botHomePath(root, 'shared')).toThrow('Invalid bot id')
  })
})

describe('bot skills', () => {
  it('links .claude/skills to .agents/skills so one folder serves every harness', () => {
    const home = createBotHome(root, 'b2', { definition: {} })
    writeFileSync(join(home, '.agents', 'skills', 'note.txt'), 'x')
    expect(readFileSync(join(home, '.claude', 'skills', 'note.txt'), 'utf8')).toBe('x')
  })
})
