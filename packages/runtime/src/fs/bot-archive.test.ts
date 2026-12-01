import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { botSkillsDir, createBotHome } from './bot-home'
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

  function skill(home: string, name: string, description: string, folder = botSkillsDir(home)): void {
    mkdirSync(join(folder, name), { recursive: true })
    writeFileSync(join(folder, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n`)
  }

  it('keeps the skills link of the new home, so Claude still reads the imported skills', async () => {
    const home = createBotHome(root, 'b1', { definition: { name: 'Ops' } })
    skill(home, 'deploy', 'Ships a release.')
    const file = join(root, 'ops.tar.gz')
    await exportBotHome(home, file)

    const extracted = await extractBotArchive(file)
    const target = createBotHome(join(root, 'other'), 'b2', { definition: { name: 'Ops' } })
    installBotArchive(extracted.dir, target)
    discardBotArchive(extracted.dir)
    expect(readlinkSync(join(target, '.claude', 'skills'))).toBe(join('..', '.agents', 'skills'))
    expect(existsSync(join(target, '.claude', 'skills', 'deploy', 'SKILL.md'))).toBe(true)
  })

  it('refuses an archive with a link out of its folder', async () => {
    const home = createBotHome(root, 'b1', { definition: { name: 'Ops' } })
    symlinkSync(root, join(home, 'outside'), 'dir')
    const absolute = join(root, 'absolute.tar.gz')
    await exportBotHome(home, absolute)
    await expect(extractBotArchive(absolute)).rejects.toThrow()

    rmSync(join(home, 'outside'))
    symlinkSync(join('..', '..', '..'), join(home, 'outside'), 'dir')
    const relative = join(root, 'relative.tar.gz')
    await exportBotHome(home, relative)
    await expect(extractBotArchive(relative)).rejects.toThrow()
  })
})
