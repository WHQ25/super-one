import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildBotMemoryIndex, scanBotMemory } from './bot-memory'

let home: string

function note(path: string, frontmatter: string, body = 'Body.\n'): void {
  const file = join(home, 'memory', path)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, frontmatter ? `---\n${frontmatter}\n---\n${body}` : body, 'utf8')
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bot-memory-'))
  mkdirSync(join(home, 'memory'))
})
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

describe('buildBotMemoryIndex', () => {
  it('follows no link: not a linked memory folder, a linked note, a linked group, nor a linked index', () => {
    const outside = mkdtempSync(join(tmpdir(), 'bot-memory-outside-'))
    try {
      writeFileSync(join(outside, 'secret.md'), '---\ntype: Note\ndescription: Host secret.\n---\nBody.\n')
      writeFileSync(join(outside, 'target.md'), 'keep me')
      note('real.md', 'type: Note\ndescription: A real note.')
      symlinkSync(join(outside, 'secret.md'), join(home, 'memory', 'linked.md'))
      symlinkSync(outside, join(home, 'memory', 'group'))
      symlinkSync(join(outside, 'target.md'), join(home, 'memory', 'index.md'))
      const index = buildBotMemoryIndex(home)
      expect(index).toContain('A real note.')
      expect(index).not.toContain('Host secret.')
      expect(scanBotMemory(home).groups).toEqual([])
      expect(readFileSync(join(outside, 'target.md'), 'utf8')).toBe('keep me')
      expect(existsSync(join(outside, 'index.md'))).toBe(false)

      // The memory folder itself swapped for a link: nothing is read from it or written into it.
      rmSync(join(home, 'memory'), { recursive: true })
      symlinkSync(outside, join(home, 'memory'))
      expect(buildBotMemoryIndex(home)).toBe('')
      expect(scanBotMemory(home)).toEqual({ notes: [], groups: [] })
      expect(existsSync(join(outside, 'index.md'))).toBe(false)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('is empty for a bot that knows nothing yet', () => {
    expect(buildBotMemoryIndex(home)).toBe('')
    rmSync(join(home, 'memory'), { recursive: true })
    expect(buildBotMemoryIndex(home)).toBe('')
  })

  it('lists top-level notes, counts folders, and leaves deprecated notes out', () => {
    note('release-checklist.md', 'type: Playbook\ntitle: Release checklist\ndescription: Steps to cut a release.')
    note('old-flow.md', 'type: Note\ndescription: How releases used to work.\nstatus: deprecated')
    note('scratch.md', '', 'No frontmatter here.\n')
    note('browser/github.com/login.md', 'type: Playbook\ndescription: Sign in with the passkey.')
    note('browser/github.com/actions.md', 'type: Note\ndescription: Where CI logs are.')
    note('computer/macos/com.apple.Notes/export.md', 'type: Note\ndescription: Export a note.')
    note('projects/github.com-acme-app-1/build.md', 'type: Note\ndescription: Build needs bun.')
    const index = buildBotMemoryIndex(home)
    expect(index.split('\n')).toEqual([
      '- release-checklist.md — Steps to cut a release.',
      '- scratch.md — scratch (no description; read the file)',
      '- browser/github.com/ — 2 notes; see browser/github.com/index.md',
      '- computer/macos/com.apple.Notes/ — 1 note; see computer/macos/com.apple.Notes/index.md',
      '- projects/github.com-acme-app-1/ — 1 note; see projects/github.com-acme-app-1/index.md',
    ])
    const top = readFileSync(join(home, 'memory', 'index.md'), 'utf8')
    expect(top).toContain('[Release checklist](release-checklist.md)')
    expect(top).toContain('# Deprecated')
    expect(readFileSync(join(home, 'memory', 'browser', 'github.com', 'index.md'), 'utf8')).toContain('(login.md)')
  })

  it('picks up a note written after the last build without the bot touching index.md', () => {
    note('a.md', 'type: Note\ndescription: A.')
    expect(buildBotMemoryIndex(home)).toBe('- a.md — A.')
    note('b.md', 'type: Note\ndescription: B.')
    expect(buildBotMemoryIndex(home)).toBe('- a.md — A.\n- b.md — B.')
  })

  it('ends a capped index with a count of what is not listed', () => {
    for (let i = 0; i < 40; i++) note(`note-${String(i).padStart(2, '0')}.md`, `type: Note\ndescription: Note number ${i} with some words.`)
    const index = buildBotMemoryIndex(home, 400)
    expect(index.length).toBeLessThanOrEqual(400)
    expect(index).toMatch(/more entries not listed; see memory\/index\.md\]$/)
  })

  it('scans notes and folders for the files panel', () => {
    note('a.md', 'type: Note\ndescription: A.')
    note('device/ios/com.example/x.md', 'type: Note\ndescription: X.')
    const scan = scanBotMemory(home)
    expect(scan.notes.map((n) => n.path)).toEqual(['a.md'])
    expect(scan.groups).toEqual([{ path: 'device/ios/com.example', notes: [expect.objectContaining({ path: 'device/ios/com.example/x.md', parsed: true })] }])
    expect(existsSync(join(home, 'memory', 'index.md'))).toBe(false)
  })
})
