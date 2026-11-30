import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { botNoteMachineTarget } from '@superone/shared/bot-management'
import { DEFAULT_MACHINE_MD } from '@superone/runtime/fs/bot-home'
import { botFilePath, botFilesView, copyBotNoteToMachine, readBotFile, writeBotFile } from './bot-files'

let root: string
let botHome: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bot-files-'))
  botHome = join(root, 'bots', 'b1')
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function note(path: string, text: string): void {
  const file = join(botHome, 'memory', path)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text, 'utf8')
}

describe('botNoteMachineTarget', () => {
  it('maps site and app notes, never project, top-level or index notes', () => {
    expect(botNoteMachineTarget('browser/github.com/login.md')).toEqual({ family: 'browser', domain: 'github.com', topic: 'login' })
    expect(botNoteMachineTarget('device/ios/com.acme.app/onboarding.md')).toEqual({ family: 'device', platform: 'ios', appId: 'com.acme.app', topic: 'onboarding' })
    expect(botNoteMachineTarget('projects/github.com-acme-app/browser/github.com/login.md')).toBeNull()
    expect(botNoteMachineTarget('release.md')).toBeNull()
    expect(botNoteMachineTarget('browser/github.com/index.md')).toBeNull()
  })
})

describe('copyBotNoteToMachine', () => {
  const okf = (description: string, body: string) => `---\ntype: Playbook\ntitle: Login\ndescription: ${description}\n---\n${body}\n`

  it('writes the note into the machine store and replaces it on a second copy', async () => {
    note('browser/github.com/login.md', okf('Sign in with the passkey', 'Use the passkey, not the password.'))
    expect(await copyBotNoteToMachine(botHome, root, 'browser/github.com/login.md')).toEqual({ created: true })
    const machineFile = join(root, 'browser', 'memory', 'github.com', 'login.md')
    expect(readFileSync(machineFile, 'utf8')).toContain('Use the passkey, not the password.')
    expect(existsSync(join(root, 'browser', 'memory', 'github.com', 'index.md'))).toBe(true)
    note('browser/github.com/login.md', okf('Sign in with the passkey', 'Passkey first; the SMS fallback is off.'))
    expect(await copyBotNoteToMachine(botHome, root, 'browser/github.com/login.md')).toEqual({ created: false })
    expect(readFileSync(machineFile, 'utf8')).toContain('SMS fallback is off')
  })

  it('refuses notes the machine store has no place for', async () => {
    await expect(copyBotNoteToMachine(botHome, root, 'release.md')).rejects.toThrow('Only a site or app note')
    await expect(copyBotNoteToMachine(botHome, root, 'browser/github.com/missing.md')).rejects.toThrow()
  })
})

describe('botFilesView and botFilePath for MACHINE.md', () => {
  it('ensures and scopes MACHINE.md per computer', () => {
    const hostView = botFilesView(botHome, root)
    expect(hostView.machinePath).toBe(join(root, 'bots', 'machines', 'host', 'MACHINE.md'))
    expect(readBotFile(root, hostView.machinePath)).toBe(DEFAULT_MACHINE_MD)

    const remote = { kind: 'remote' as const, environmentId: 'env-node' }
    const remotePath = botFilePath(botHome, root, { kind: 'machine' }, remote)
    expect(remotePath).toBe(join(root, 'bots', 'machines', 'remote-env-node', 'MACHINE.md'))
    writeBotFile(root, remotePath, '- Harnesses: codex\n')
    expect(readBotFile(root, remotePath)).toBe('- Harnesses: codex\n')
    expect(readBotFile(root, hostView.machinePath)).toBe(DEFAULT_MACHINE_MD)
  })
})

describe('files a sandboxed bot can replace with links', () => {
  it('are neither shown nor saved through the link', () => {
    const secret = join(root, 'secret.txt')
    writeFileSync(secret, 'host secret')
    mkdirSync(join(botHome, 'memory'), { recursive: true })
    symlinkSync(secret, join(botHome, 'SOUL.md'))
    symlinkSync(root, join(botHome, 'memory', 'out'))
    const soul = botFilePath(botHome, root, { kind: 'soul' })
    expect(() => readBotFile(root, soul)).toThrow('link')
    expect(() => writeBotFile(root, soul, 'overwritten')).toThrow('link')
    // A linked folder on the way to a note counts too.
    expect(() => writeBotFile(root, botFilePath(botHome, root, { kind: 'note', path: 'out/secret.md' }), 'x')).toThrow('link')
    expect(readFileSync(secret, 'utf8')).toBe('host secret')
    expect(existsSync(join(root, 'secret.md'))).toBe(false)
    // A file that does not exist yet reads as empty and can be created.
    const fresh = botFilePath(botHome, root, { kind: 'note', path: 'new/note.md' })
    expect(readBotFile(root, fresh)).toBe('')
    writeBotFile(root, fresh, 'Body.')
    expect(readBotFile(root, fresh)).toBe('Body.')
  })
})
