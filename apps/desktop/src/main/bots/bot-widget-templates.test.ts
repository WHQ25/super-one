import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock, nodeRecords } = vi.hoisted(() => ({ getDbMock: vi.fn(), nodeRecords: new Map<string, unknown>() }))
const USER_DATA = join(tmpdir(), `bot-widgets-userdata-${process.pid}`)
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA, getVersion: () => '0.0.0-test' }, BrowserWindow: vi.fn() }))
vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../usage-stats-service', () => ({ activityHarnessKind: vi.fn(), recordSessionStarted: vi.fn(), recordMessageCounts: vi.fn() }))
vi.mock('../mcp/artifact-registry', () => ({ currentHostActionConnection: () => null }))
vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({
    environmentIdOf: (connectionId: string) => ({ 'conn-sbx': 'env-sbx', 'conn-mac': 'env-mac' })[connectionId] ?? null,
    getGateway: (environmentId: string) => ({ sessions: { get: vi.fn(async ({ sessionId }: { sessionId: string }) => nodeRecords.get(`${environmentId}:${sessionId}`) ?? null) } }),
  }),
}))

import type { BotSpec } from '@superone/shared/bot'
import { ensureBotsSchema, insertBotNodeSession, insertBotSandboxRow, setBotSandboxNode } from '../db/db-bots'
import { executeWidgetSaveTool, executeWidgetShowTool, listWidgetTemplatesHandler } from '../generative-ui/mcp-server'
import { projectTemplateDir, saveTemplate } from '../generative-ui/template-store'
import { superoneHome } from '../superone-home'
import { configureBotService, _resetBotServiceForTests, type BotService } from './bot-service'
import { _resetBotBrowserForTests } from './bot-browser'
import { _resetNodeBotSessionsForTests, setBotNodePort, type BotNodePort } from './bot-node'
import { botHomeIdFor } from '@superone/shared/bot-home'
import { prepareBotHomePost } from './bot-home-post-prep'
import { getBotRow } from '../db/db-bots'
import { botOwnTemplates, botPostTemplates } from './bot-widget-templates'

let db: Database.Database
let home: string
let bots: BotService
/** The files of each node's bot homes, by `<environment>:<project>:<relative path>`. */
let nodeFiles: Map<string, string>
let calls: string[]

const spec = (name: string, computer: BotSpec['computer'] = { kind: 'host' }): BotSpec => ({ version: 1, name, description: name, runtime: { harnessId: 'claude' }, computer })
const text = (reply: { content: Array<{ text: string }> }) => reply.content[0]!.text
const CHART = { title: 'Burndown', code: '<div>burndown</div>', description: 'sprint burndown' }

/** A node that keeps files the way `workspace.*` does: folders exist once a file is in them. */
const port = {
  environment: async (environmentId: string) => ({ connectionId: environmentId.replace('env-', 'conn-'), label: environmentId, harnessIds: ['claude'] }),
  openHome: async (_connectionId: string, path: string) => ({ projectId: `home:${path}`, path }),
  listDir: async (_connectionId: string, ref: { environmentId: string; projectId: string; relativePath: string }) => {
    calls.push(`list ${ref.relativePath}`)
    const prefix = `${ref.environmentId}:${ref.projectId}:${ref.relativePath}/`
    const names = new Set([...nodeFiles.keys()].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length).split('/')[0]!))
    return [...names].map((name) => ({ name, type: name.includes('.') && !name.startsWith('.') ? 'file' : 'directory' }))
  },
  readFile: async (_connectionId: string, ref: { environmentId: string; projectId: string; relativePath: string }) => {
    calls.push(`read ${ref.relativePath}`)
    const found = nodeFiles.get(`${ref.environmentId}:${ref.projectId}:${ref.relativePath}`)
    if (found === undefined) throw Object.assign(new Error('path not found'), { code: 'not_found' })
    return found
  },
  writeFile: async (_connectionId: string, input: { environmentId: string; projectId: string; relativePath: string; content: string }) => {
    calls.push(`write ${input.relativePath}`)
    nodeFiles.set(`${input.environmentId}:${input.projectId}:${input.relativePath}`, input.content)
  },
} as unknown as BotNodePort

function putOnNode(environmentId: string, botId: string, id: string, title: string, code = `<div>${title}</div>`, projectId = `home:~/.superone/bots/${botId}`): void {
  const at = `${environmentId}:${projectId}:.superone/widget/${id}`
  nodeFiles.set(`${at}/template.json`, JSON.stringify({ id, title, version: 3, createdAt: '2026-11-01T00:00:00.000Z' }))
  nodeFiles.set(`${at}/widget.html`, code)
}

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotsSchema(db)
  getDbMock.mockReturnValue(db)
  home = mkdtempSync(join(tmpdir(), 'bot-widgets-'))
  nodeFiles = new Map()
  calls = []
  nodeRecords.clear()
  _resetBotBrowserForTests()
  _resetNodeBotSessionsForTests()
  bots = configureBotService({ superoneHome: () => home, isEnabled: () => true, defaultHarness: () => 'claude', getSession: () => null, disposeSession: async () => {} })
  setBotNodePort(port)
  // A template in the user's own library, which no bot is to see or replace.
  saveTemplate({ user: superoneHome() }, { id: 'users-dashboard', scope: 'user', code: '<div>the user\'s</div>', title: 'The user\'s dashboard' })
})

afterEach(() => {
  setBotNodePort(null)
  _resetBotServiceForTests()
  rmSync(home, { recursive: true, force: true })
  rmSync(USER_DATA, { recursive: true, force: true })
})

/** The widget tools as a session calls them; `workingDir` is where a session on this machine works. */
function tools(sessionId: string, connectionId?: string, workingDir?: string) {
  const opts = { skipWidgetGate: true, sessionId, ownTemplates: (only?: string) => botOwnTemplates(sessionId, connectionId, workingDir, only) }
  return {
    list: async () => text(await listWidgetTemplatesHandler(opts)),
    save: (args: Record<string, unknown>) => executeWidgetSaveTool(args, opts),
    show: (template: string) => executeWidgetShowTool({ title: 't', template }, opts),
  }
}

function postTemplate(botId: string, sessionId: string, template: string, workingDir?: string, environmentId = 'local') {
  return prepareBotHomePost({ widget: { template } }, {
    botId, sessionId, environmentId, homeId: botHomeIdFor(botId),
    resolveTemplates: (id) => botPostTemplates(getBotRow(botId)!, environmentId, sessionId, workingDir, id),
  })
}

describe('a bot\'s widget templates', () => {
  it('leaves anyone else\'s session with the user\'s library', async () => {
    expect(await botOwnTemplates('users-session', undefined, '/Users/me/project')).toBeNull()
    expect(await botOwnTemplates('users-remote-session', 'conn-nas', undefined)).toBeNull()
    expect(await tools('users-session').list()).toContain('users-dashboard')
  })

  it('are saved into its home for a bot on this machine, which reads the user\'s library and changes nothing in it', async () => {
    const scout = bots.create({ spec: spec('Scout') })
    const other = bots.create({ spec: spec('Other') })
    const sessionId = bots.ensureHomeThread(scout.id).sessionId
    const session = tools(sessionId)

    // The library of the computer it runs on is its to render.
    expect(await session.list()).toContain('`users-dashboard` (user)')
    expect(text(await session.show('users-dashboard'))).toContain('bot_home_post')
    expect((await postTemplate(scout.id, sessionId, 'users-dashboard')).prepared?.widget?.code).toContain("the user's")
    // Not its to save into, or to replace a template in: the same id saved lands in its own home under a name of its own.
    expect(text(await session.save({ id: 'users-dashboard', scope: 'user', ...CHART }))).toContain('saves widget templates into its own home')
    const copied = /widget template "([^"]+)"/.exec(text(await session.save({ id: 'users-dashboard', ...CHART })))![1]!
    expect(copied).not.toBe('users-dashboard')
    expect(JSON.parse(text(await tools('users-session').show('users-dashboard'))).widget_code).toContain('the user\'s')

    const id = /widget template "([^"]+)"/.exec(text(await session.save({ id: 'burndown', ...CHART })))![1]!
    expect(existsSync(join(projectTemplateDir(scout.homePath!, id), 'widget.html'))).toBe(true)
    expect(await session.list()).toContain(`\`${id}\` (own)`)
    expect((await postTemplate(scout.id, sessionId, id)).prepared?.widget?.code).toContain('burndown')
    // Another bot and the user see none of it.
    expect(await tools(bots.ensureHomeThread(other.id).sessionId).list()).not.toContain(id)
    expect(await tools('users-session').list()).not.toContain(id)
  })

  it('reads a project\'s templates only for a bot the user gave that project to', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'bot-widgets-repo-'))
    try {
      saveTemplate({ project: repo }, { id: 'release-board', scope: 'project', code: '<div>release</div>', title: 'Release board' })
      const scout = bots.create({ spec: { ...spec('Scout'), projects: [{ remote: 'git@example.com:team/app.git', path: repo }] } })
      const other = bots.create({ spec: spec('Other') })
      const scoutSession = bots.ensureHomeThread(scout.id).sessionId

      expect(await tools(scoutSession, undefined, repo).list()).toContain('`release-board` (project)')
      expect((await postTemplate(scout.id, scoutSession, 'release-board', repo)).prepared?.widget?.code).toContain('release')
      // In its own checkout of it as well.
      const checkout = join(scout.homePath!, 'projects', 'app', 'fix-login')
      saveTemplate({ project: checkout }, { id: 'branch-board', scope: 'project', code: '<div>branch</div>', title: 'Branch board' })
      expect(await tools(scoutSession, undefined, checkout).list()).toContain('`branch-board` (project)')
      // A save from there still lands in its home, and the project's template is not replaced.
      const saved = /widget template "([^"]+)"/.exec(text(await tools(scoutSession, undefined, repo).save({ id: 'release-board', ...CHART })))![1]!
      expect(saved).not.toBe('release-board')
      expect(existsSync(join(projectTemplateDir(scout.homePath!, saved), 'widget.html'))).toBe(true)

      // A bot that was not given the project reads nothing of it, wherever its session claims to work.
      const stranger = tools(bots.ensureHomeThread(other.id).sessionId, undefined, repo)
      expect(await stranger.list()).not.toContain('release-board')
      expect((await postTemplate(other.id, bots.ensureHomeThread(other.id).sessionId, 'release-board', repo)).error).toBeTruthy()
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('are read from, and saved into, its home on the computer it runs on', async () => {
    const ops = bots.create({ spec: spec('Ops', { kind: 'remote', environmentId: 'env-mac' }) })
    insertBotNodeSession({ environmentId: 'env-mac', sessionId: 'home-1', botId: ops.id, role: 'home', harnessId: 'claude', homePath: '/h' })
    putOnNode('env-mac', ops.id, 'uptime', 'Uptime')
    putOnNode('env-mac', ops.id, 'Not An Id', 'Skipped')
    putOnNode('env-mac', ops.id, 'huge', 'Huge', 'x'.repeat(1024 * 1024 + 1))
    const session = tools('home-1', 'conn-mac')
    const leftBefore = readdirSync(tmpdir()).filter((name) => name.startsWith('superone-bot-widgets-'))

    const listed = await session.list()
    expect(listed).toContain('`uptime` (own)')
    // This desktop's library is the user's on another computer: not read from there.
    expect(listed).not.toContain('users-dashboard')
    expect(listed).not.toContain('Skipped')
    expect(listed).not.toContain('huge')

    // One template is asked for by name: the folder is not listed, nothing else is read.
    calls = []
    const shown = await postTemplate(ops.id, 'home-1', 'uptime', undefined, 'env-mac')
    expect(shown.prepared?.widget?.code).toContain('<div>Uptime</div>')
    expect(calls).toEqual(['read .superone/widget/uptime/widget.html', 'read .superone/widget/uptime/template.json'])
    expect((await postTemplate(ops.id, 'home-1', 'users-dashboard', undefined, 'env-mac')).error).toBeTruthy()

    // A save goes back to the node, one version on from the one there, the code before what describes it.
    calls = []
    expect(text(await session.save({ id: 'uptime', title: 'Uptime', code: '<div>Uptime v4</div>' }))).toContain('Updated widget template "uptime" (project scope, v4)')
    const at = `env-mac:home:~/.superone/bots/${ops.id}:.superone/widget/uptime`
    expect(calls.filter((call) => call.startsWith('write'))).toEqual(['write .superone/widget/uptime/widget.html', 'write .superone/widget/uptime/template.json'])
    expect(nodeFiles.get(`${at}/widget.html`)).toBe('<div>Uptime v4</div>')
    expect(JSON.parse(nodeFiles.get(`${at}/template.json`)!)).toMatchObject({ id: 'uptime', version: 4, createdAt: '2026-11-01T00:00:00.000Z' })
    expect(text(await session.save({ id: 'x', scope: 'user', ...CHART }))).toContain('saves widget templates into its own home')

    // Nothing of a call is left on this desktop.
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith('superone-bot-widgets-'))).toEqual(leftBefore)
    expect(existsSync(projectTemplateDir(ops.homePath!, 'uptime'))).toBe(false)
  })

  it('are the same for a bot in a sandbox, and the user\'s own session on that kind of computer is not a bot\'s', async () => {
    const reader = bots.create({ spec: spec('Reader', { kind: 'sandbox', environmentId: 'superone-bot-4f2a9c1e' }) })
    insertBotSandboxRow({ name: 'superone-bot-4f2a9c1e', botId: reader.id, backend: 'docker', port: 49_201, guiPort: null })
    setBotSandboxNode('superone-bot-4f2a9c1e', { environmentId: 'env-sbx', connectionId: 'conn-sbx' })
    const ops = bots.create({ spec: spec('Ops', { kind: 'remote', environmentId: 'env-mac' }) })
    putOnNode('env-sbx', reader.id, 'reading-list', 'Reading list')
    putOnNode('env-mac', ops.id, 'uptime', 'Uptime')

    // Every session in a sandbox is its bot's, the runs its scheduler starts included.
    const run = await tools('run-7', 'conn-sbx').list()
    expect(run).toContain('reading-list')
    expect(run).not.toContain('uptime')
    // On a paired machine a session without the bot's mark is the user's.
    expect(await tools('users-remote-session', 'conn-mac').list()).toContain('users-dashboard')
  })

  it('reads, on its own computer, the templates of the repository a work session runs in', async () => {
    const ops = bots.create({ spec: spec('Ops', { kind: 'remote', environmentId: 'env-mac' }) })
    putOnNode('env-mac', ops.id, 'uptime', 'Uptime')
    putOnNode('env-mac', ops.id, 'release-board', 'Release board', '<div>release</div>', 'repo-app')
    nodeRecords.set('env-mac:work-1', { botOwner: { botId: ops.id, role: 'work' }, projectId: 'repo-app' })
    nodeRecords.set('env-mac:run-1', { botOwner: { botId: ops.id, role: 'run' }, projectId: `home:~/.superone/bots/${ops.id}` })

    const work = tools('work-1', 'conn-mac')
    const listed = await work.list()
    expect(listed).toContain('`uptime` (own)')
    expect(listed).toContain('`release-board` (project)')
    expect(JSON.parse(text(await work.show('release-board'))).widget_code).toContain('<div>release</div>')
    // A save from the work session lands in the bot's home there, not in the repository.
    const saved = /widget template "([^"]+)"/.exec(text(await work.save({ id: 'release-board', title: 'Mine', code: '<div>mine</div>' })))![1]!
    expect(nodeFiles.get(`env-mac:home:~/.superone/bots/${ops.id}:.superone/widget/${saved}/widget.html`)).toBe('<div>mine</div>')
    expect(nodeFiles.get('env-mac:repo-app:.superone/widget/release-board/widget.html')).toBe('<div>release</div>')
    // A run in its home reads no repository.
    expect(await tools('run-1', 'conn-mac').list()).not.toContain('`release-board` (project)')
  })
})
