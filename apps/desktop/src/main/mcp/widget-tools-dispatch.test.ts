import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const USER_DATA = join(tmpdir(), 'widget-dispatch-userdata')
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({}))
vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  app: { getPath: (name: string) => (name === 'userData' ? USER_DATA : tmpdir()), getVersion: () => '0.0.0-test' },
}))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../app-settings-service', () => ({ readAppSettings: () => ({}) }))
vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({
    listEnvironments: async () => [
      { connectionId: 'local', environmentId: 'desktop', kind: 'local', label: 'Desktop', state: 'connected' },
      { connectionId: 'conn-1', environmentId: 'node', kind: 'remote', label: 'Node', state: 'connected', capabilities: { methods: ['session.archive'] } },
    ],
    connect: async () => ({ environmentId: 'node', capabilities: { methods: ['session.archive'] } }),
    getGateway: () => ({ sessions: { archive: async () => ({ content: [{ type: 'text', text: 'the node\'s own sessions' }] }) } }),
    environmentIdOf: () => 'node',
  }),
}))
vi.mock('./guides/overview.md?raw', () => ({ default: 'overview' }))
vi.mock('./guides/manifest.md?raw', () => ({ default: 'manifest' }))
vi.mock('./guides/permissions.md?raw', () => ({ default: 'permissions' }))
vi.mock('./guides/api/theme.md?raw', () => ({ default: 'theme' }))
vi.mock('./guides/api/locale.md?raw', () => ({ default: 'locale' }))
vi.mock('./guides/api/agent.md?raw', () => ({ default: 'agent' }))
vi.mock('./guides/api/system.md?raw', () => ({ default: 'system' }))
vi.mock('./guides/api/ui.md?raw', () => ({ default: 'ui' }))
vi.mock('./guides/api/host.md?raw', () => ({ default: 'miniapp-host' }))
vi.mock('./guides/packaging.md?raw', () => ({ default: 'packaging' }))
vi.mock('./guides/icon.md?raw', () => ({ default: 'icon' }))
vi.mock('./guides/recipes.md?raw', () => ({ default: 'recipes' }))
vi.mock('./guides/tools.md?raw', () => ({ default: 'tools' }))

import { executeSuperoneMcpTool } from './superone-mcp-tool-surface'
import { setHostToolReach } from './host-tool-reach'
import { setOtherMachinesPolicy } from './environment-archive-tools'

/**
 * The widget tools run through the same dispatcher as the stdio bridge, DeepSeek and a
 * remote node's Host Actions. They answer there as they do on the MCP server: a remote
 * node reads the reply it forwards to its harness from this.
 */
afterEach(() => {
  setHostToolReach(null)
  setOtherMachinesPolicy(null)
  rmSync(USER_DATA, { recursive: true, force: true })
})

describe('the widget tools outside the MCP server', () => {
  it('answers widget_show with the payload', async () => {
    const reply = await executeSuperoneMcpTool('node-session', 'widget_show', { title: 'releases', widget_code: '<div>Release chart</div>' })
    expect(JSON.parse(reply.content[0]!.text)).toMatchObject({ title: 'releases', widget_code: '<div>Release chart</div>' })
  })

  it('answers widget_list_templates with the template list', async () => {
    const reply = await executeSuperoneMcpTool('node-session', 'widget_list_templates', {})
    expect(reply.content[0]!.text).toBeTruthy()
  })
})

describe('a call from a node, held to what its session may reach here', () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex')

  it('does not run a tool the rules refuse, and leaves a session on this desktop alone', async () => {
    setHostToolReach({ covers: (toolName) => toolName === 'widget_list_templates', check: async () => ({ refuse: 'not from a node bot' }) })
    const refused = await executeSuperoneMcpTool('node-session', 'widget_list_templates', {}, undefined, 'conn-1')
    expect(refused).toEqual({ content: [{ type: 'text', text: '[Error] not from a node bot' }], isError: true })
    // The same tool from a session here, and a tool without a rule from the node.
    expect((await executeSuperoneMcpTool('node-session', 'widget_list_templates', {})).isError).toBeUndefined()
    const shown = await executeSuperoneMcpTool('node-session', 'widget_show', { title: 'releases', widget_code: '<div>Release chart</div>' }, undefined, 'conn-1')
    expect(JSON.parse(shown.content[0]!.text)).toMatchObject({ title: 'releases' })
  })

  it('shows in a gallery only the files the rules allow, checked on the arguments the tool gets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'widget-reach-'))
    try {
      const mine = join(dir, 'mine.png')
      const theirs = join(dir, 'theirs.png')
      writeFileSync(mine, png)
      writeFileSync(theirs, png)
      const seen: unknown[] = []
      setHostToolReach({
        covers: (toolName) => toolName === 'widget_show',
        check: async (call) => { seen.push(call); return { fileAllowed: (path) => path === mine } },
      })
      const show = (path: string) => executeSuperoneMcpTool('node-session', 'widget_show', { title: 'shots', template: '@native/image-gallery', data: { images: [{ path }] } }, undefined, 'conn-1')

      expect((await show(mine)).isError).toBeUndefined()
      const refused = await show(theirs)
      expect(refused.isError).toBe(true)
      expect(refused.content[0]!.text).toContain('points at a file that does not exist')
      expect(seen[0]).toMatchObject({ sessionId: 'node-session', connectionId: 'conn-1', toolName: 'widget_show' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the session tools called from a node, held to the caller\'s own machine', () => {
  it('read that machine and are refused this desktop, each of them', async () => {
    const asked: string[] = []
    setOtherMachinesPolicy(async ({ sessionId, connectionId }) => {
      asked.push(`${sessionId}@${connectionId}`)
      return 'reads the sessions of the computer it runs on'
    })
    for (const toolName of ['session_list', 'session_search', 'session_read', 'project_list', 'session_tag_list']) {
      const refused = await executeSuperoneMcpTool('node-session', toolName, { environmentId: 'desktop', allProjects: true, query: 'why', sessionId: 's1' }, undefined, 'conn-1')
      expect(refused.isError, toolName).toBe(true)
      expect(refused.content[0]!.text, toolName).toContain('reads the sessions of the computer it runs on')
    }
    expect(asked).toEqual(Array(5).fill('node-session@conn-1'))
    const own = await executeSuperoneMcpTool('node-session', 'session_list', {}, undefined, 'conn-1')
    expect(own.content[0]!.text).toBe('the node\'s own sessions')
    const info = await executeSuperoneMcpTool('node-session', 'environment_get_info', { include: [] }, undefined, 'conn-1')
    expect(info.content[0]!.text).toContain('node')
    expect(info.content[0]!.text).not.toContain('desktop')
  })
})
