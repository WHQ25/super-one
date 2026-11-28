import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBotHome } from './bot-home'
import { discardBotArchive, exportBotHome, extractBotArchive, installBotArchive } from './bot-archive'

let root: string

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'bot-archive-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('moving a bot by its folder', () => {
  it('exports the home without its checkouts and recreates it elsewhere', async () => {
    const home = createBotHome(root, 'b1', { definition: { name: 'Ops' }, soul: 'Calm.' })
    writeFileSync(join(home, 'memory', 'deploy.md'), '---\ntype: Note\ndescription: Deploy\n---\n')
    mkdirSync(join(home, 'projects', 'repo', 'checkout'), { recursive: true })
    writeFileSync(join(home, 'projects', 'repo', 'checkout', 'big.bin'), 'x')
    const file = join(root, 'ops.tar.gz')
    await exportBotHome(home, file)

    const extracted = await extractBotArchive(file)
    expect(extracted.definition).toEqual({ name: 'Ops' })
    const target = join(root, 'other', 'b2')
    mkdirSync(target, { recursive: true })
    installBotArchive(extracted.dir, target)
    discardBotArchive(extracted.dir)
    expect(readFileSync(join(target, 'SOUL.md'), 'utf8')).toBe('Calm.\n')
    expect(existsSync(join(target, 'memory', 'deploy.md'))).toBe(true)
    expect(existsSync(join(target, 'projects'))).toBe(false)
    expect(existsSync(join(target, 'bot.json'))).toBe(false)
  })

  it('refuses an archive that is not a bot export', async () => {
    const folder = join(root, 'plain')
    mkdirSync(folder)
    writeFileSync(join(folder, 'readme.txt'), 'hi')
    const file = join(root, 'plain.tar.gz')
    await exportBotHome(folder, file)
    await expect(extractBotArchive(file)).rejects.toThrow('no bot.json')
  })
})
