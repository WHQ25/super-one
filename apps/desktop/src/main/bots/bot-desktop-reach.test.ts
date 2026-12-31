import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock, nodeRecords, node } = vi.hoisted(() => ({
  getDbMock: vi.fn(),
  nodeRecords: new Map<string, unknown>(),
  node: { down: false, asked: 0 },
}))
// This desktop's data directory, where each session's files from its node are mirrored.
const USER_DATA = join(tmpdir(), `bot-reach-userdata-${process.pid}`)
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA } }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))
vi.mock('../mcp/artifact-registry', () => ({ currentHostActionConnection: () => null }))
vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({
    environmentIdOf: (connectionId: string) => ({ 'conn-sbx': 'env-sbx', 'conn-mac': 'env-mac' })[connectionId] ?? null,
    getGateway: (environmentId: string) => ({
      sessions: {
        get: vi.fn(async ({ sessionId }: { sessionId: string }) => {
          node.asked++
          if (node.down) throw new Error('rpc timed out')
          return nodeRecords.get(`${environmentId}:${sessionId}`) ?? null
        }),
      },
    }),
  }),
}))

import type { BotSpec } from '@superone/shared/bot'
import { LAYOUT_ACT_ACTIONS } from '@superone/shared/layout-control'
import { ensureBotsSchema, insertBotNodeSession, insertBotSandboxRow, setBotSandboxNode } from '../db/db-bots'
import { hostToolReach, setHostToolReach } from '../mcp/host-tool-reach'
import { configureBotService, _resetBotServiceForTests, type BotService } from './bot-service'
import { _resetBotBrowserForTests } from './bot-browser'
import { _resetNodeBotSessionsForTests } from './bot-node'
import { botDesktopReach, botSessionRecordsRefusal, type BotReachDeps } from './bot-desktop-reach'
import { botAccessView, setBotAccess } from './bot-access'
import { getBotRow } from '../db/db-bots'
import { sessionZoneDir } from '../media/media-output-paths'
import { withinSessionZone } from '../environment/sync-zone-paths'

let db: Database.Database
let home: string
let bots: BotService
/** The settings the bot's own computer keeps, and every change sent to it. */
let settings: Record<string, unknown>
let patches: Array<{ connectionId: string; patch: Record<string, unknown> }>
let depsLoaded: number
/** The sandbox bot, whose session `run-1` the calls below come from. */
let readerId: string
/** The user's switch in the bot's Bot Info tab. */
const allow = (kind: 'session-records' | 'media-generation', allowed = true) => setBotAccess(getBotRow(readerId)!, { kind, allowed })

const spec = (name: string, computer: BotSpec['computer']): BotSpec => ({ version: 1, name, description: name, runtime: { harnessId: 'claude' }, computer })

const deps: BotReachDeps = {
  environmentIdOf: (connectionId) => ({ 'conn-sbx': 'env-sbx', 'conn-mac': 'env-mac' })[connectionId] ?? null,
  // The real check, on real directories: links and missing paths are what it is for.
  withinSessionZone,
  nodeSettings: async () => settings,
  patchNodeSettings: async (connectionId, patch) => {
    patches.push({ connectionId, patch })
    for (const [key, value] of Object.entries(patch)) settings[key] = value && typeof value === 'object' && !Array.isArray(value) ? { ...(settings[key] as object), ...value } : value
    return settings
  },
}

/** A call as it reaches the desktop from the sandbox bot's session `run-1`. */
const boxed = (toolName: string, args: Record<string, unknown> = {}) => hostToolReach('run-1', toolName, args, 'conn-sbx')
const refused = async (toolName: string, args: Record<string, unknown> = {}) => (await boxed(toolName, args)).reply?.content[0]?.text ?? null
/** A path in the mirror of `run-1`'s own files; nothing is there unless a test puts it there. */
const own = (file: string) => join(sessionZoneDir('run-1'), file)
/** A file of the user's on this desktop, outside every session's mirror. */
const users = (file: string) => join(USER_DATA, 'Documents', file)
function put(path: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, 'x')
  return path
}

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-reach-'))
  nodeRecords.clear()
  node.down = false
  node.asked = 0
  _resetNodeBotSessionsForTests()
  mkdirSync(sessionZoneDir('run-1'), { recursive: true })
  settings = { claude: { model: 'opus', permissionMode: 'default' }, codex: { model: 'gpt' }, projectsDir: '~/Projects', experimentalClaudeOpenAiChatEnabled: false }
  patches = []
  depsLoaded = 0
  _resetBotBrowserForTests()
  bots = configureBotService({ superoneHome: () => home, isEnabled: () => true, defaultHarness: () => 'claude', getSession: () => null, disposeSession: async () => {} })
  const reader = bots.create({ spec: spec('Reader', { kind: 'sandbox', environmentId: 'superone-bot-4f2a9c1e' }) })
  readerId = reader.id
  insertBotSandboxRow({ name: 'superone-bot-4f2a9c1e', botId: reader.id, backend: 'docker', port: 49_201, guiPort: null })
  setBotSandboxNode('superone-bot-4f2a9c1e', { environmentId: 'env-sbx', connectionId: 'conn-sbx' })
  const ops = bots.create({ spec: spec('Ops', { kind: 'remote', environmentId: 'env-mac' }) })
  insertBotNodeSession({ environmentId: 'env-mac', sessionId: 'home-1', botId: ops.id, role: 'home', harnessId: 'claude', homePath: '/h' })
  setHostToolReach(botDesktopReach(async () => { depsLoaded++; return deps }))
})

afterEach(() => {
  setHostToolReach(null)
  _resetBotServiceForTests()
  rmSync(home, { recursive: true, force: true })
  rmSync(USER_DATA, { recursive: true, force: true })
})

describe('a bot on another computer, on this desktop', () => {
  it('leaves the user\'s own session on a node alone, for every tool that has a rule', async () => {
    const reach = botDesktopReach(async () => deps)
    const covered = new Set(['layout_act', 'layout_snapshot', 'config_read', 'config_apply', 'speech_list_providers', 'media_list_providers', 'speech_generate', 'speech_transcribe', 'media_generate_image', 'media_generate_video', 'browser_navigate', 'browser_download', 'browser_upload_file', 'miniapp_dev_setup', 'miniapp_dev_register', 'miniapp_dev_pack', 'miniapp_dev_update_types', 'widget_show', 'read_manual', 'session_list', 'automation_list'].filter((toolName) => reach.covers(toolName)))
    expect(covered.size).toBe(18)
    for (const [toolName, args] of [
      ['layout_act', { action: 'close_tab', target: 'foreground', tab: 't1' }],
      ['layout_snapshot', { target: { environmentId: 'env-other', sessionId: 'someone' } }],
      ['config_read', {}],
      ['config_apply', { changes: [{ key: 'theme', value: 'dark' }] }],
      ['speech_list_providers', {}],
      ['media_list_providers', {}],
      ['speech_generate', { text: 'hello' }],
      ['speech_transcribe', { path: '/Users/me/notes.m4a' }],
      ['media_generate_image', { prompt: 'x', reference_image_paths: ['/Users/me/a.png'] }],
      ['media_generate_video', { prompt: 'x', first_frame_path: '/Users/me/a.png' }],
      ['browser_navigate', { url: 'file:///Users/me/notes.html' }],
      ['browser_download', { url: 'file:///Users/me/notes.html' }],
      ['browser_upload_file', { selector: 'input', files: ['/Users/me/cv.pdf'] }],
      ['miniapp_dev_setup', { name: 'N', slug: 'n', directory: '/Users/me/app', scope: 'user' }],
      ['miniapp_dev_register', { directory: '/Users/me/app', installScope: 'user' }],
      ['miniapp_dev_pack', { appDir: '/Users/me/app', outputDir: '/Users/me/Desktop' }],
      ['miniapp_dev_update_types', { appDir: '/Users/me/app' }],
      ['widget_show', {}],
    ] as Array<[string, Record<string, unknown>]>) {
      covered.delete(toolName)
      expect(await hostToolReach('users-remote-session', toolName, args, 'conn-mac'), toolName).toEqual({})
    }
    // Every tool that has a rule was tried.
    expect([...covered]).toEqual([])
    expect(patches).toEqual([])
    // Nothing of this machine was read for it, and the node was asked whose session it is once, not per call.
    expect(depsLoaded).toBe(0)
    expect(node.asked).toBe(1)
  })

  it('asks no node at all where no bot lives, and holds a bot to its own while Bots is switched off', async () => {
    node.down = true
    // A paired machine no bot runs on: its sessions are the user's, whatever the node would say.
    expect(await hostToolReach('users-session', 'layout_act', { action: 'close_tab', target: 'foreground', tab: 't1' }, 'conn-nas')).toEqual({})
    expect(node.asked).toBe(0)
    // A sandbox's scheduler may still fire a routine while the feature is off here: that run is the bot's all the same.
    _resetBotServiceForTests()
    configureBotService({ superoneHome: () => home, isEnabled: () => false, defaultHarness: () => 'claude', getSession: () => null, disposeSession: async () => {} })
    expect(await refused('layout_act', { action: 'close_tab', target: 'foreground', tab: 't1' })).toContain('not another session')
  })

  it('refuses a tool with a rule when the node cannot say whose session it is, and no other tool', async () => {
    nodeRecords.set('env-mac:run-9', { botOwner: { botId: 'whoever', role: 'run' } })
    node.down = true
    const verdict = await hostToolReach('run-9', 'speech_transcribe', { path: '/Users/me/notes.m4a' }, 'conn-mac')
    expect(verdict.reply?.content[0]?.text).toContain('Could not ask the node whose session this is')
    expect(await hostToolReach('run-9', 'read_manual', { domain: 'product' }, 'conn-mac')).toEqual({})
    // A bot's session this desktop started is known without asking.
    expect((await hostToolReach('home-1', 'speech_transcribe', { path: '/Users/me/notes.m4a' }, 'conn-mac')).reply?.isError).toBe(true)
  })

  describe('the window', () => {
    it('arranges its own session and the window', async () => {
      for (const args of [
        { action: 'resize_window', width: 1200, height: 800 },
        { action: 'enter_fullscreen' },
        { action: 'hide_sidebar' },
        { action: 'open_file', path: 'src/main.ts' },
        { action: 'close_tab', tab: 't1', target: 'caller' },
        { action: 'show_panel', target: { environmentId: 'localhost', sessionId: 'run-1' } },
        { action: 'focus_session', target: { environmentId: 'env-sbx', sessionId: 'run-1' } },
      ]) expect(await boxed('layout_act', args)).toEqual({})
      expect(await boxed('layout_snapshot')).toEqual({})
      expect(await boxed('layout_snapshot', { target: 'caller' })).toEqual({})
    })

    it('does not name another session', async () => {
      for (const args of [
        { action: 'close_tab', tab: 't1', target: 'foreground' },
        { action: 'open_file', path: '/Users/me/secrets.txt', target: { environmentId: 'env-desktop', sessionId: 'users-session' } },
        // Its own id on another machine is another session.
        { action: 'focus_tab', tab: 't1', target: { environmentId: 'env-mac', sessionId: 'run-1' } },
        { action: 'focus_session', target: { environmentId: 'localhost', sessionId: 'users-session' } },
        { action: 'split_session', sessionId: 'users-session' },
        { action: 'split_session', sessionIds: ['run-1'] },
        { action: 'close_split', closeAll: true },
        { action: 'resize_window', width: 1200, sessionId: 'users-session' },
      ]) expect(await refused('layout_act', args)).toContain('Reader arranges its own session and the window, not another session.')
      expect(await refused('layout_snapshot', { target: 'foreground' })).toContain('not another session')
      expect(await refused('layout_snapshot', { target: { environmentId: 'env-desktop', sessionId: 'users-session' } })).toContain('not another session')
    })

    it('lets through, on its own session, every action but the two that place other sessions', async () => {
      const refusedActions: string[] = []
      for (const action of LAYOUT_ACT_ACTIONS) {
        if ((await boxed('layout_act', { action })).reply?.isError) refusedActions.push(action)
      }
      expect(refusedActions).toEqual(['split_session', 'close_split'])
      // An action the layout tool does not know is its to refuse, on the bot's own session only.
      expect(await boxed('layout_act', { action: 'teleport' })).toEqual({})
      expect(await refused('layout_act', { action: 'teleport', target: 'foreground' })).toContain('not another session')
    })
  })

  describe('settings', () => {
    it('reads the settings of the computer it runs on, not the desktop\'s', async () => {
      const read = JSON.parse((await boxed('config_read', { domain: 'general' })).reply!.content[0]!.text)
      expect(read).toMatchObject({ scope: 'the computer this bot runs on', environmentId: 'env-sbx' })
      expect(read.fields).toEqual([
        { key: 'claude.model', value: 'opus' },
        { key: 'claude.permissionMode', value: 'default' },
        { key: 'codex.model', value: 'gpt' },
        { key: 'projectsDir', value: '~/Projects' },
        { key: 'experimentalClaudeOpenAiChatEnabled', value: false },
      ])
    })

    it('changes them there, by the keys it read', async () => {
      const applied = JSON.parse((await boxed('config_apply', { changes: [{ key: 'claude.permissionMode', value: 'acceptEdits' }, { key: 'projectsDir', value: '~/Work' }] })).reply!.content[0]!.text)
      expect(patches).toEqual([{ connectionId: 'conn-sbx', patch: { claude: { permissionMode: 'acceptEdits' }, projectsDir: '~/Work' } }])
      expect(applied).toMatchObject({ status: 'applied', scope: 'the computer this bot runs on' })
      expect(applied.fields).toContainEqual({ key: 'claude.permissionMode', value: 'acceptEdits' })
      // The same from a bot on a paired machine, on that machine.
      await hostToolReach('home-1', 'config_apply', { changes: [{ key: 'codex.model', value: 'o4' }] }, 'conn-mac')
      expect(patches[1]).toEqual({ connectionId: 'conn-mac', patch: { codex: { model: 'o4' } } })
    })

    it('refuses a key its computer does not have, and anything kept on the desktop, without writing', async () => {
      expect(await refused('config_apply', { changes: [{ key: 'claude.model', value: 'sonnet' }, { key: 'theme', value: 'dark' }] })).toContain('"theme" is not a setting of the computer this bot runs on')
      expect(await refused('config_apply', { resource: { resource: 'ai-provider', operation: 'create' } })).toContain('kept on the user\'s desktop')
      expect(await refused('config_apply', {})).toContain('needs changes')
      expect(patches).toEqual([])
    })
  })

  describe('speech and images, billed to the user\'s providers', () => {
    it('are not its to use until the user lets this bot, and are taken back with the switch', async () => {
      const memo = put(own('memo.m4a'))
      for (const [toolName, args] of [
        ['speech_generate', { text: 'hello' }],
        ['speech_transcribe', { path: memo }],
        ['media_generate_image', { prompt: 'a cat' }],
        ['media_generate_video', { prompt: 'a cat' }],
      ] as Array<[string, Record<string, unknown>]>) {
        expect(await refused(toolName, args), toolName).toContain('may not use this desktop\'s speech and image generation')
      }
      allow('media-generation')
      expect(await boxed('speech_generate', { text: 'hello' })).toEqual({})
      expect(await boxed('speech_transcribe', { path: memo })).toEqual({})
      expect(await boxed('media_generate_image', { prompt: 'a cat' })).toEqual({})
      // Being let to generate does not open the user's files to it.
      expect(await refused('speech_transcribe', { path: put(users('meeting.m4a')) })).toContain('not one of this session\'s')
      allow('media-generation', false)
      expect(await refused('speech_generate', { text: 'hello' })).toContain('may not use')
      // Which providers the user set up is told with the same switch.
      expect(await refused('speech_list_providers')).toContain('may not use')
      expect(await refused('media_list_providers')).toContain('may not use')
      allow('media-generation')
      expect(await boxed('speech_list_providers')).toEqual({})
      expect(await boxed('media_list_providers')).toEqual({})
    })
  })

  describe('the sessions of the user\'s other machines', () => {
    it('are not its to read until the user lets this bot', async () => {
      const call = { sessionId: 'run-1', connectionId: 'conn-sbx' }
      expect(await botSessionRecordsRefusal(call)).toContain('Reader reads the sessions of the computer it runs on')
      allow('session-records')
      expect(await botSessionRecordsRefusal(call)).toBeNull()
      // One grant is not the other.
      expect(await refused('speech_generate', { text: 'hello' })).toContain('may not use')
      allow('session-records', false)
      expect(await botSessionRecordsRefusal(call)).not.toBeNull()
      // The user's own session on a node is nobody's to hold back.
      expect(await botSessionRecordsRefusal({ sessionId: 'users-remote-session', connectionId: 'conn-mac' })).toBeNull()
    })

    it('are a grant for a bot on another computer only, shown as such, and dropped when the bot moves', async () => {
      expect(botAccessView(getBotRow(readerId)!)).toMatchObject({ runsElsewhere: true, sessionRecords: false, mediaGeneration: false })
      allow('session-records')
      allow('media-generation')
      expect(botAccessView(getBotRow(readerId)!)).toMatchObject({ sessionRecords: true, mediaGeneration: true })

      const scout = bots.create({ spec: spec('Scout', { kind: 'host' }) })
      expect(botAccessView(scout)).toMatchObject({ runsElsewhere: false, sessionRecords: false, mediaGeneration: false })
      expect(() => setBotAccess(scout, { kind: 'session-records', allowed: true })).toThrow('runs on this machine')

      // Moved to another computer, it asks the user again there.
      await bots.applyUpdate(readerId, spec('Reader', { kind: 'remote', environmentId: 'env-mac' }))
      expect(botAccessView(getBotRow(readerId)!)).toMatchObject({ runsElsewhere: true, sessionRecords: false, mediaGeneration: false })
    })
  })

  describe('files on this desktop', () => {
    beforeEach(() => allow('media-generation'))

    it('opens a file of its own session, and no other', async () => {
      expect(await boxed('speech_transcribe', { path: put(own('memo.m4a')) })).toEqual({})
      const meeting = put(users('meeting.m4a'))
      expect(await refused('speech_transcribe', { path: meeting })).toContain(`reaches only its own files from here: ${meeting} is not one of this session's`)
      // Another session's mirror, a way out of its own by name or by a link planted in it, and a path that is not absolute.
      expect(await refused('speech_transcribe', { path: put(join(sessionZoneDir('users-session'), 'memo.m4a')) })).toContain('not one of this session\'s')
      expect(await refused('speech_transcribe', { path: own('../users-session/memo.m4a') })).toContain('not one of this session\'s')
      symlinkSync(dirname(meeting), own('link-out'))
      expect(await refused('speech_transcribe', { path: own('link-out/meeting.m4a') })).toContain('not one of this session\'s')
      expect(await refused('speech_transcribe', { path: 'memo.m4a' })).toContain('not one of this session\'s')
    })

    it('loads and downloads in the browser here web addresses only, not even a file of its own', async () => {
      for (const toolName of ['browser_navigate', 'browser_download']) {
        for (const url of ['https://example.com/a?b=file:///etc/passwd', 'http://localhost:5173/', 'about:blank', 'data:text/plain;base64,eA==', 'example.com/docs', 'localhost:5173', 'localhost:5173/app?x=1', undefined]) {
          expect(await boxed(toolName, { url }), `${toolName} ${url}`).toEqual({})
        }
        const key = pathToFileURL(put(users('id_rsa'))).href
        for (const url of [key, key.replace('file:', 'FILE:'), `  ${key}`, 'file:/etc/passwd', 'file://fileserver/share/id_rsa', 'local-file:///Users/me/project/.env', 'superone-app://notes/index.html', pathToFileURL(put(own('report.html'))).href]) {
          expect(await refused(toolName, { url }), `${toolName} ${url}`).toContain('its browser opens web addresses only')
        }
      }
    })

    it('uploads to a page only a file of its own session', async () => {
      expect(await boxed('browser_upload_file', { selector: 'input[type=file]', files: [put(own('report.pdf'))] })).toEqual({})
      const key = put(users('id_rsa'))
      expect(await refused('browser_upload_file', { selector: 'input[type=file]', files: [own('report.pdf'), key] })).toContain(`${key} is not one of this session's`)
    })

    it('refuses the whole call when one file of several is not its own', async () => {
      expect(await boxed('media_generate_image', { prompt: 'x', reference_image_paths: [own('a.png'), own('b.png')] })).toEqual({})
      expect(await boxed('media_generate_image', { prompt: 'x' })).toEqual({})
      expect(await refused('media_generate_image', { prompt: 'x', reference_image_paths: [own('a.png'), '/Users/me/Pictures/passport.png'] })).toContain('/Users/me/Pictures/passport.png')
      expect(await refused('media_generate_video', { prompt: 'x', first_frame_path: own('a.png'), reference_video_paths: ['/Users/me/clip.mp4'] })).toContain('/Users/me/clip.mp4')
      expect(await refused('media_generate_image', { prompt: 'x', reference_image_paths: [42] })).toContain('not one of this session\'s')
    })

    it('shows in a gallery only files of its own session and refuses widget_show for remote Bot Home sessions', async () => {
      const { fileAllowed } = await boxed('widget_show', { template: '@native/image-gallery', data: { images: [{ path: own('a.png') }] } })
      expect(fileAllowed?.(put(own('a.png')))).toBe(true)
      expect(fileAllowed?.(put(users('passport.png')))).toBe(false)
      const homeVerdict = await hostToolReach('home-1', 'widget_show', { title: 'Card', widget_code: '<div/>' }, 'conn-mac')
      expect(homeVerdict.reply?.isError).toBe(true)
      expect(homeVerdict.reply?.content[0]?.text).toContain('bot_home_post')
    })
  })

  describe('mini-apps', () => {
    it('are built from its own files, in directories that need not exist yet', async () => {
      expect(await boxed('miniapp_dev_setup', { name: 'Notes', slug: 'notes', directory: own('apps/notes'), projectDir: own('apps'), scope: 'project' })).toEqual({})
      // Left out, the scope is the project's and nothing is installed: the tools' own defaults.
      expect(await boxed('miniapp_dev_setup', { name: 'Notes', slug: 'notes', directory: own('apps/notes'), projectDir: own('apps') })).toEqual({})
      expect(await boxed('miniapp_dev_register', { directory: own('apps/notes') })).toEqual({})
      expect(await boxed('miniapp_dev_register', { directory: own('apps/notes'), installScope: 'project', projectDir: own('apps') })).toEqual({})
      expect(await boxed('miniapp_dev_register', { directory: own('apps/notes'), installScope: 'none' })).toEqual({})
      expect(await boxed('miniapp_dev_pack', { appDir: own('apps/notes'), outputDir: own('out') })).toEqual({})
      expect(await boxed('miniapp_dev_update_types', { appDir: own('apps/notes') })).toEqual({})

      expect(await refused('miniapp_dev_setup', { name: 'Notes', slug: 'notes', directory: '/Users/me/project/apps/notes' })).toContain('/Users/me/project/apps/notes')
      expect(await refused('miniapp_dev_setup', { name: 'Notes', slug: 'notes', directory: own('apps/notes'), projectDir: '/Users/me/project', scope: 'project' })).toContain('/Users/me/project')
      expect(await refused('miniapp_dev_pack', { appDir: own('apps/notes'), outputDir: '/Users/me/Desktop' })).toContain('/Users/me/Desktop')
      expect(await refused('miniapp_dev_update_types', { appDir: '/Users/me/project/app' })).toContain('/Users/me/project/app')
    })

    it('are never installed for every project of the user\'s computer', async () => {
      expect(await refused('miniapp_dev_setup', { name: 'Notes', slug: 'notes', directory: own('apps/notes'), scope: 'user' })).toContain('cannot install a mini-app for every project on the user\'s computer')
      expect(await refused('miniapp_dev_register', { directory: own('apps/notes'), installScope: 'user', force: true })).toContain('cannot install a mini-app for every project')
      // The tools install computer-wide for any scope they do not know, so none passes by being misspelt.
      for (const scope of ['USER', 'global', '', null, 1]) {
        expect(await refused('miniapp_dev_setup', { name: 'Notes', slug: 'notes', directory: own('apps/notes'), scope }), String(scope)).toContain('cannot install a mini-app for every project')
        expect(await refused('miniapp_dev_register', { directory: own('apps/notes'), installScope: scope }), String(scope)).toContain('cannot install a mini-app for every project')
      }
      expect(await refused('miniapp_dev_setup', { name: 'Notes', slug: 'notes', directory: own('apps/notes'), scope: 'none' })).toContain('cannot install a mini-app for every project')
    })
  })
})
