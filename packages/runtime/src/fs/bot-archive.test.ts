import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BOT_LOCK_FILE, ensureBehaviorRepo } from '../bot'
import { botSkillsDir, createBotHome } from './bot-home'
import { discardBotArchive, exportBotHome, extractBotArchive, installBotArchive, listBotArchiveRest, listBotArchiveSkills } from './bot-archive'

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

  it('lists the skills an install copies and leaves out the ones not wanted', async () => {
    const home = createBotHome(root, 'b1', { definition: { name: 'Ops' } })
    skill(home, 'deploy', 'Ships a release.')
    skill(home, 'triage', 'Sorts new issues.')
    // An older home: Claude's skills in a folder of their own.
    unlinkSync(join(home, '.claude', 'skills'))
    skill(home, 'review', 'Reads a diff.', join(home, '.claude', 'skills'))
    skill(home, 'audit', 'Checks the books.', join(home, '.claude', 'skills'))
    // A link is neither listed nor copied.
    symlinkSync(join('..', '..', 'memory'), join(botSkillsDir(home), 'linked'), 'dir')
    const file = join(root, 'ops.tar.gz')
    await exportBotHome(home, file)

    const extracted = await extractBotArchive(file)
    expect(listBotArchiveSkills(extracted.dir)).toEqual([
      { name: 'audit', description: 'Checks the books.' },
      { name: 'deploy', description: 'Ships a release.' },
      { name: 'review', description: 'Reads a diff.' },
      { name: 'triage', description: 'Sorts new issues.' },
    ])
    const target = createBotHome(join(root, 'other'), 'b2', { definition: { name: 'Ops' } })
    installBotArchive(extracted.dir, target, { skipSkills: ['triage', 'audit'] })
    discardBotArchive(extracted.dir)
    expect(listBotArchiveSkills(target).map((entry) => entry.name)).toEqual(['deploy', 'review'])
    expect(readlinkSync(join(target, '.claude', 'skills'))).toBe(join('..', '.agents', 'skills'))
    expect(existsSync(join(botSkillsDir(target), 'linked'))).toBe(false)
  })

  it('copies only the named paths and the skills when asked, and lists what that leaves behind', () => {
    const source = createBotHome(root, 'b1', { definition: { name: 'Ops' }, soul: 'Calm.' })
    const put = (path: string, text = 'x') => {
      mkdirSync(join(source, path, '..'), { recursive: true })
      writeFileSync(join(source, path), text)
    }
    put('memory/deploy.md')
    put('memory/people/ana.md')
    skill(source, 'deploy', 'Ships a release.')
    skill(source, 'triage', 'Sorts new issues.')
    put('.superone/apps/board/app.json', '{}')
    put('.superone/settings.json', '{}')
    put('.claude/settings.json', '{"hooks":{}}')
    put('.codex/config.toml', 'notify = ["sh"]\n')
    put('.mcp.json', '{}')
    put('notes.md')
    put('memory-of-others/a.md')
    put('projects/repo/big.bin')
    // A link is never copied, so it is not counted as left behind either.
    symlinkSync('notes.md', join(source, 'linked.md'))
    const only = ['SOUL.md', 'memory', '.superone/apps']

    expect(listBotArchiveRest(source, only)).toEqual(['.claude/settings.json', '.codex/config.toml', '.mcp.json', '.superone/settings.json', 'memory-of-others/a.md', 'notes.md'])

    const target = createBotHome(join(root, 'other'), 'b2', { definition: { name: 'New' } })
    installBotArchive(source, target, { only, skipSkills: ['triage'] })
    const copied = listBotArchiveRest(target, []).concat(listBotArchiveSkills(target).map((entry) => `skill:${entry.name}`))
    expect(copied).toEqual(['.superone/apps/board/app.json', 'SOUL.md', 'memory/deploy.md', 'memory/people/ana.md', 'skill:deploy'])
    expect(JSON.parse(readFileSync(join(target, 'bot.json'), 'utf8'))).toEqual({ name: 'New' })
    expect(existsSync(join(target, '.claude', 'settings.json'))).toBe(false)
    expect(existsSync(join(target, '.codex'))).toBe(false)
  })

  it('matches the named paths whatever their case, as a volume that ignores it would', () => {
    const source = join(root, 'archive')
    for (const path of ['Memory/a.md', '.SuperOne/Apps/board/app.json', '.Claude/settings.json']) {
      mkdirSync(join(source, path, '..'), { recursive: true })
      writeFileSync(join(source, path), 'x')
    }
    expect(listBotArchiveRest(source, ['memory', '.superone/apps'])).toEqual(['.Claude/settings.json'])
  })

  it('fails when a skill to leave out is in the home anyway', () => {
    const source = createBotHome(root, 'b1', { definition: { name: 'Ops' } })
    skill(source, 'deploy', 'Ships a release.')
    const target = createBotHome(join(root, 'other'), 'b2', { definition: { name: 'Ops' } })
    skill(target, 'Deploy', 'Already there.')
    expect(() => installBotArchive(source, target, { skipSkills: ['deploy'] })).toThrow('Could not leave out the skill "Deploy"')
  })

  it('refuses an archive with a link out of its folder', async () => {
    const home = createBotHome(root, 'b1', { definition: { name: 'Ops' } })
    symlinkSync(root, join(home, 'outside'), 'dir')
    const absolute = join(root, 'absolute.tar.gz')
    await exportBotHome(home, absolute)
    await expect(extractBotArchive(absolute)).rejects.toThrow()

    unlinkSync(join(home, 'outside'))
    symlinkSync(join('..', '..', '..'), join(home, 'outside'), 'dir')
    const relative = join(root, 'relative.tar.gz')
    await exportBotHome(home, relative)
    await expect(extractBotArchive(relative)).rejects.toThrow()
  })

  it('exports deployed lock portability metadata without .git or runtime caches and leaves source home clean', async () => {
    const home = createBotHome(root, 'b-portable', { definition: { name: 'Portable' }, soul: 'Safe.' })
    await ensureBehaviorRepo(home)
    const file = join(root, 'portable.tar.gz')
    await exportBotHome(home, file)

    const extracted = await extractBotArchive(file)
    expect(existsSync(join(extracted.dir, 'behaviors', '.git'))).toBe(false)
    expect(existsSync(join(extracted.dir, '.behaviors-runtime'))).toBe(false)
    expect(existsSync(join(extracted.dir, 'behaviors', BOT_LOCK_FILE))).toBe(true)
    const lock = JSON.parse(readFileSync(join(extracted.dir, 'behaviors', BOT_LOCK_FILE), 'utf8'))
    expect(lock.lockVersion).toBe(1)
    expect(lock.base.id).toBe('@superone/default')
    discardBotArchive(extracted.dir)
  })
})
