import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  botHomePath,
  botMachineDir,
  botMachineFile,
  botMachineKey,
  botUserFile,
  createBotHome,
  DEFAULT_MACHINE_MD,
  DEFAULT_USER_MD,
  ensureBotMachine,
  isBotPathLinked,
  readBotText,
  removeBotHome,
  writeBotJson,
  writeBotText,
} from './bot-home'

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
    expect(readFileSync(botMachineFile(root), 'utf8')).toBe(DEFAULT_MACHINE_MD)
    expect(existsSync(join(home, 'CLAUDE.md'))).toBe(false)
    expect(existsSync(join(home, 'AGENTS.md'))).toBe(false)
  })

  it('never rewrites an existing soul, USER.md, or MACHINE.md', () => {
    createBotHome(root, 'b1', { definition: {}, soul: 'first' })
    writeFileSync(botUserFile(root), 'mine', 'utf8')
    writeFileSync(botMachineFile(root), 'host-quirk', 'utf8')
    createBotHome(root, 'b1', { definition: { v: 2 }, soul: 'second' })
    expect(readFileSync(join(root, 'bots', 'b1', 'SOUL.md'), 'utf8')).toBe('first\n')
    expect(readFileSync(botUserFile(root), 'utf8')).toBe('mine')
    expect(readFileSync(botMachineFile(root), 'utf8')).toBe('host-quirk')
  })

  it('keys and stores MACHINE.md per computer without overwriting', () => {
    expect(botMachineKey()).toBe('host')
    expect(botMachineKey({ kind: 'host' })).toBe('host')
    expect(botMachineKey({ kind: 'remote', environmentId: 'node/1:dev' })).toBe('remote-node_1_dev')
    expect(botMachineKey({ kind: 'sandbox', environmentId: 'superone-bot-1234' })).toBe('sandbox-superone-bot-1234')
    const remote = { kind: 'remote' as const, environmentId: 'node/1:dev' }
    expect(botMachineDir(root, remote)).toBe(join(root, 'bots', 'machines', 'remote-node_1_dev'))
    const file = ensureBotMachine(root, remote)
    expect(file).toBe(join(root, 'bots', 'machines', 'remote-node_1_dev', 'MACHINE.md'))
    expect(readFileSync(file, 'utf8')).toBe(DEFAULT_MACHINE_MD)
    writeFileSync(file, 'custom', 'utf8')
    expect(ensureBotMachine(root, remote)).toBe(file)
    expect(readFileSync(file, 'utf8')).toBe('custom')
  })

  it('never reads or writes a bot file through a link', () => {
    const home = createBotHome(root, 'a', { definition: { name: 'A' }, soul: 'Soul.' })
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.md'), 'host secret')
    expect(readBotText(home, join(home, 'SOUL.md'))).toBe('Soul.\n')
    expect(readBotText(home, join(home, 'missing.md'))).toBeNull()

    symlinkSync(join(outside, 'secret.md'), join(home, 'linked.md'))
    symlinkSync(outside, join(home, 'dir'))
    expect(isBotPathLinked(home, join(home, 'linked.md'))).toBe(true)
    expect(isBotPathLinked(home, join(home, 'dir', 'secret.md'))).toBe(true)
    expect(isBotPathLinked(home, join(home, 'dir', 'not', 'there.md'))).toBe(true)
    expect(readBotText(home, join(home, 'linked.md'))).toBeNull()
    expect(readBotText(home, join(home, 'dir', 'secret.md'))).toBeNull()
    expect(() => writeBotText(home, join(home, 'linked.md'), 'x')).toThrow('link')

    // The definition mirror is the host's file: a link planted there is replaced, and the linked file keeps its content.
    rmSync(join(home, 'bot.json'))
    symlinkSync(join(outside, 'secret.md'), join(home, 'bot.json'))
    writeBotJson(home, { name: 'B' })
    expect(JSON.parse(readFileSync(join(home, 'bot.json'), 'utf8'))).toEqual({ name: 'B' })
    expect(readFileSync(join(outside, 'secret.md'), 'utf8')).toBe('host secret')
    // Links above the root are the user's own layout and are not the bot's doing.
    symlinkSync(root, join(outside, 'alias'))
    expect(isBotPathLinked(join(outside, 'alias', 'bots', 'a'), join(outside, 'alias', 'bots', 'a', 'SOUL.md'))).toBe(false)
  })

  it('removes a home for good, and unlinks a linked one without following it', () => {
    createBotHome(root, 'b1', { definition: {} })
    expect(removeBotHome(root, 'b1')).toBe(true)
    expect(existsSync(join(root, 'bots', 'b1'))).toBe(false)
    expect(existsSync(join(root, 'bots', '.trash'))).toBe(false)
    expect(removeBotHome(root, 'b1')).toBe(false)

    const outside = mkdtempSync(join(tmpdir(), 'bot-home-outside-'))
    writeFileSync(join(outside, 'keep.md'), 'not the bot\'s')
    symlinkSync(outside, join(root, 'bots', 'b2'))
    expect(removeBotHome(root, 'b2')).toBe(true)
    expect(readFileSync(join(outside, 'keep.md'), 'utf8')).toBe('not the bot\'s')
    rmSync(outside, { recursive: true, force: true })
  })

  it('refuses ids that escape the bots folder', () => {
    expect(() => botHomePath(root, '../x')).toThrow('Invalid bot id')
    expect(() => botHomePath(root, 'shared')).toThrow('Invalid bot id')
    expect(() => botHomePath(root, 'machines')).toThrow('Invalid bot id')
  })
})

describe('bot skills', () => {
  it('links .claude/skills to .agents/skills so one folder serves every harness', () => {
    const home = createBotHome(root, 'b2', { definition: {} })
    writeFileSync(join(home, '.agents', 'skills', 'note.txt'), 'x')
    expect(readFileSync(join(home, '.claude', 'skills', 'note.txt'), 'utf8')).toBe('x')
  })
})
