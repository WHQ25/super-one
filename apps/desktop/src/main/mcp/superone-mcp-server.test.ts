import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

type ToolReply = { content: Array<{ type: string; text: string }>; isError?: boolean }
type ToolHandler = (input: Record<string, unknown>) => Promise<ToolReply>

const { mockRegisterTool, mockBuiltInTool, mockSendToolListChanged, mockIsConnected } = vi.hoisted(() => {
  const mockRemove = vi.fn()
  const mockRegisterTool = vi.fn((_name: string, _opts: unknown, handler: ToolHandler) => {
    const entry = { remove: mockRemove, handler }
    return entry
  })
  const mockBuiltInTool = vi.fn()
  const mockSendToolListChanged = vi.fn()
  const mockIsConnected = vi.fn(() => true)
  return { mockRemove, mockRegisterTool, mockBuiltInTool, mockSendToolListChanged, mockIsConnected }
})
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({}))
vi.mock('@modelcontextprotocol/sdk/server/mcp.js', () => ({
  McpServer: vi.fn(function(this: Record<string, unknown>) {
    this.tool = mockBuiltInTool
    this.registerTool = mockRegisterTool
    this.sendToolListChanged = mockSendToolListChanged
    this.isConnected = mockIsConnected
  }),
}))
vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
}))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../app-settings-service', () => ({
  readAppSettings: () => ({}),
}))
const { mockCreateMiniApp, mockCacheAppEntry } = vi.hoisted(() => ({
  mockCreateMiniApp: vi.fn(),
  mockCacheAppEntry: vi.fn(),
}))
vi.mock('../miniapp/desktop-miniapp-runtime', () => ({
  getDesktopMiniAppRuntime: () => ({
    service: {
      setupDevMiniApp: mockCreateMiniApp,
      registerDevMiniApp: vi.fn(),
      installDevPointer: vi.fn(),
    },
    packager: {
      packApp: vi.fn(),
      getPreapprovedByPath: vi.fn(() => []),
    },
  }),
  rememberMiniAppBasePath: mockCacheAppEntry,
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

import {
  createSuperoneMcpServer,
  disposeSuperoneMcpServer,
  registerAppTools,
  unregisterAppTools,
  isToolPreapproved,
  markAppToolPreapproved,
  setAppToolExecutor,
  initSuperoneMcpServer,
  registerAppTemplates,
  unregisterAppTemplates,
  submitToolIntercept,
  cancelToolIntercept,
  setToolSyncCallbacks,
  setSessionHostProvider,
  setMiniAppCatalog,
  addToolsChangedListener,
  clearSessionPendingCalls,
  executeAppTool,
} from './superone-mcp-server'
import log from '../logger'
import { setBotToolScopeResolver } from '../bots/bot-tools-scope'
import { executeSuperoneMcpTool, listSuperoneMcpTools } from './superone-mcp-tool-surface'
import {
  clearCodexManagedCapabilityPolicy,
  setCodexManagedCapabilityPolicy,
} from '../codex/codex-managed-capability-policy'
import { LAUNCH_PERMISSION_MODE_DESCRIPTION } from './superone-mcp-builtin-defs'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import type { ZodArray, ZodObject, ZodOptional, ZodRawShape, ZodTypeAny } from 'zod'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import type { MiniAppToolDefinition, MiniAppToolInterceptOpenRequest } from '@superone/shared/miniapp-types'

const PROJ_A = '/proj-a'
const PROJ_B = '/proj-b'
const pluginExecutor = vi.fn<(
  projectDir: string,
  appId: string,
  toolName: string,
  args: Record<string, unknown>,
) => Promise<unknown>>()

function makeTools(...names: string[]): MiniAppToolDefinition[] {
  return names.map((n) => ({
    name: n,
    description: `Tool ${n}`,
    inputSchema: { type: 'object', properties: { x: { type: 'string' } } },
  }))
}

/** Register app tools and preapprove them so executor permission gate does not block unit tests. */
function registerAppToolsPreapproved(
  sessionId: string,
  projectDir: string,
  appId: string,
  tools: MiniAppToolDefinition[],
): void {
  registerAppTools(sessionId, projectDir, appId, tools)
  for (const t of tools) markAppToolPreapproved(appId, t.name)
}

function getLastHandler(toolName: string): ToolHandler {
  const call = mockRegisterTool.mock.calls.find((c) => c[0] === toolName)
  if (!call) throw new Error(`Tool ${toolName} not registered`)
  return call[2]
}

/** Invoke the fixed miniapp_call tool for an authorized app. */
function callMiniapp(
  appId: string,
  tool: string,
  input: Record<string, unknown> = {},
): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }> {
  const handler = getLastHandler('miniapp_call')
  return handler({ appId, tool, input })
}

beforeEach(() => {
  vi.clearAllMocks()
  pluginExecutor.mockResolvedValue({ ok: true })
  setAppToolExecutor(pluginExecutor)
  // Clear residual authorizations from any session id used in this file
  for (const sid of [PROJ_A, PROJ_B, 'sess-a', 'sess-b', 'perm-path-session']) {
    for (const app of [
      'test-app', 'other-app', 'shared-app', 'weather', 'standalone-app', 'bad',
      'hitl-app', 'no-tpl-app', 'lazy-codex-app', 'hello',
    ]) {
      unregisterAppTools(sid, app)
    }
    disposeSuperoneMcpServer(sid)
  }
  setToolSyncCallbacks(null)
  clearCodexManagedCapabilityPolicy(PROJ_A)
  clearCodexManagedCapabilityPolicy(PROJ_B)
  createSuperoneMcpServer(PROJ_A)
})

describe('session collaboration tools', () => {
  it('always lists collaboration tools', () => {
    const names = listSuperoneMcpTools(PROJ_A).map((tool) => tool.name)
    expect(names).toEqual(expect.arrayContaining([
      'session_collab_list_agents',
      'session_collab_request',
      'session_collab_start',
      'session_collab_send',
      'session_collab_retrieve',
    ]))
  })

  // The launch-autonomy guidance lives on the schema field, not the 700-char tool
  // description, so it has to be repeated on the Zod surface the in-process Claude
  // server registers — the JSON-Schema half alone would leave Claude without it.
  it('describes launch permissionMode on the Zod surface, not just the stdio descriptors', () => {
    disposeSuperoneMcpServer(PROJ_A)
    mockRegisterTool.mockClear()
    createSuperoneMcpServer(PROJ_A)

    const call = mockRegisterTool.mock.calls.find(([name]) => name === 'session_collab_request')
    expect(call, 'session_collab_request was never registered').toBeTruthy()
    const inputSchema = (call![1] as { inputSchema: Record<string, ZodTypeAny> }).inputSchema
    const launch = (inputSchema.launches as ZodArray<ZodObject<ZodRawShape>>).element
    const config = (launch.shape.config as ZodOptional<ZodObject<ZodRawShape>>).unwrap()
    expect(config.shape.permissionMode.description).toBe(LAUNCH_PERMISSION_MODE_DESCRIPTION)
  })
})

describe('registerAppTools / unregisterAppTools', () => {
  it('authorizes apps without registering per-app MCP tools (fixed miniapp_list/call surface)', () => {
    // Fixed tools come from createSuperoneMcpServer in beforeEach
    expect(mockRegisterTool.mock.calls.some((c) => c[0] === 'miniapp_list')).toBe(true)
    expect(mockRegisterTool.mock.calls.some((c) => c[0] === 'miniapp_call')).toBe(true)

    mockRegisterTool.mockClear()
    mockSendToolListChanged.mockClear()
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', makeTools('do_thing'))

    expect(mockRegisterTool.mock.calls.some((c) => c[0] === 'myapp__do_thing')).toBe(false)
    // Authorizing an app must not register tools or churn tools/list
    expect(mockRegisterTool).not.toHaveBeenCalled()
    expect(mockSendToolListChanged).not.toHaveBeenCalled()
  })

  it('does not notify tools-changed listeners when mini-apps authorize/unauthorize', () => {
    const listener = vi.fn()
    const unsubscribe = addToolsChangedListener(listener)

    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', makeTools('do_thing'))
    expect(listener).not.toHaveBeenCalled()

    unregisterAppTools(PROJ_A, 'test-app')
    expect(listener).not.toHaveBeenCalled()

    unsubscribe()
  })

  it('registers fixed miniapp tools on createSuperoneMcpServer even with no authorized apps', () => {
    disposeSuperoneMcpServer(PROJ_A)
    mockRegisterTool.mockClear()
    createSuperoneMcpServer(PROJ_A)

    expect(mockRegisterTool).toHaveBeenCalledWith(
      'miniapp_list',
      expect.anything(),
      expect.any(Function),
    )
    expect(mockRegisterTool).toHaveBeenCalledWith(
      'miniapp_call',
      expect.anything(),
      expect.any(Function),
    )
  })

  it('caches authorization when no server; miniapp_call sees it after create', async () => {
    disposeSuperoneMcpServer(PROJ_A)
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', makeTools('cached_tool'))
    createSuperoneMcpServer(PROJ_A)

    const names = listSuperoneMcpTools(PROJ_A).map((t) => t.name)
    expect(names).toContain('miniapp_list')
    expect(names).toContain('miniapp_call')
    expect(names).not.toContain('myapp__cached_tool')
  })
})

describe('standalone tool dispatch', () => {
  function makeStandaloneTool(name: string, overrides: Partial<MiniAppToolDefinition> = {}): MiniAppToolDefinition {
    return {
      name,
      description: `Tool ${name}`,
      inputSchema: { type: 'object', properties: {} },
      standalone: true,
      ...overrides,
    }
  }

  const sentMessages: Array<{ channel: string; args: unknown[] }> = []
  const mockWebContents = { send: (channel: string, ...args: unknown[]) => sentMessages.push({ channel, args }) }
  const mockWin = { webContents: mockWebContents, isDestroyed: () => false } as unknown as import('electron').BrowserWindow

  beforeEach(() => {
    sentMessages.length = 0
    initSuperoneMcpServer(() => mockWin)
  })

  afterEach(() => {
    // Reset window getter so subsequent describe blocks that don't init their own window
    // don't accidentally dispatch IPC to this mock and hang waiting for a response.
    initSuperoneMcpServer(() => null)
  })

  it('miniapp_list notes panel requirement for non-standalone tools', async () => {
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', makeTools('ui_tool'))
    const list = getLastHandler('miniapp_list')
    const reply = await list({})
    const body = JSON.parse(reply.content[0].text)
    const tool = body.apps[0].tools.find((t: { name: string }) => t.name === 'ui_tool')
    expect(tool.description).toContain('Tool ui_tool')
  })

  it('miniapp_list marks standalone tools without panel note in one-line description', async () => {
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', [makeStandaloneTool('bg_tool')])
    const list = getLastHandler('miniapp_list')
    const reply = await list({})
    const body = JSON.parse(reply.content[0].text)
    const tool = body.apps[0].tools.find((t: { name: string }) => t.name === 'bg_tool')
    expect(tool.description).toBe('Tool bg_tool')
    expect(tool.standalone).toBe(true)
  })

  it('executes standalone tools in the MiniApp Host without a mounted WebView', async () => {
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'weather', [makeStandaloneTool('forecast')])
    pluginExecutor.mockResolvedValueOnce({ ok: true, temp: 22 })

    const result = await callMiniapp('weather', 'forecast', { city: 'Tokyo' })

    expect(pluginExecutor).toHaveBeenCalledWith(
      PROJ_A,
      'weather',
      'forecast',
      { city: 'Tokyo' },
      expect.any(String),
    )
    expect(JSON.parse(result.content[0].text)).toEqual({ ok: true, temp: 22 })
  })

  it('does not open mini-app UI when executing a standalone tool', async () => {
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'standalone-app', [makeStandaloneTool('do_thing')])
    await callMiniapp('standalone-app', 'do_thing', {})

    expect(pluginExecutor).toHaveBeenCalledWith(PROJ_A, 'standalone-app', 'do_thing', {}, expect.any(String))
    expect(sentMessages).toEqual([])
  })

  it('standalone error surface returned as [Error] result', async () => {
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'bad', [makeStandaloneTool('boom_tool')])
    pluginExecutor.mockRejectedValueOnce(new Error('plugin crashed'))

    const result = await callMiniapp('bad', 'boom_tool', {})
    expect(result.content[0].text).toBe('[Error] plugin crashed')
  })

  describe('standalone + intercept', () => {
    function makeStandaloneInterceptTool(
      name: string,
      onCancel: 'reject' | 'resolve-empty' = 'reject',
    ): MiniAppToolDefinition {
      return {
        name,
        description: `Tool ${name}`,
        inputSchema: { type: 'object', properties: {} },
        standalone: true,
        renderer: {
          intercept: { template: 'confirm', onCancel },
          result: { template: 'card' },
        },
      }
    }

    it('opens intercept renderer first, then executes the MiniApp Host with merged args', async () => {
      registerAppTemplates(PROJ_A, 'hitl-app', { confirm: 'confirm.html', card: 'card.html' })
      registerAppToolsPreapproved(PROJ_A, PROJ_A, 'hitl-app', [makeStandaloneInterceptTool('confirm_increment')])

      const pending = callMiniapp('hitl-app', 'confirm_increment', { by: 1 })
      await new Promise((r) => setImmediate(r))

      const intercept = sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN)
      expect(intercept).toBeTruthy()
      const interceptReq = intercept!.args[0] as MiniAppToolInterceptOpenRequest
      expect(interceptReq.appId).toBe('hitl-app')
      expect(interceptReq.toolName).toBe('confirm_increment')
      expect(interceptReq.template).toBe('confirm')
      expect(interceptReq.templatePath).toBe('confirm.html')
      expect(interceptReq.agentInput).toEqual({ by: 1 })

      expect(pluginExecutor).not.toHaveBeenCalled()

      submitToolIntercept(interceptReq.callId, { by: 5 })
      pluginExecutor.mockResolvedValueOnce({ ok: true, value: 5 })
      const result = await pending

      expect(pluginExecutor).toHaveBeenCalledWith(
        PROJ_A,
        'hitl-app',
        'confirm_increment',
        { by: 5 },
        expect.any(String),
      )
      expect(JSON.parse(result.content[0].text)).toEqual({ ok: true, value: 5 })
    })

    it('honors onCancel: reject — never executes the MiniApp Host and surfaces error', async () => {
      registerAppTemplates(PROJ_A, 'hitl-app', { confirm: 'confirm.html', card: 'card.html' })
      registerAppToolsPreapproved(PROJ_A, PROJ_A, 'hitl-app', [makeStandaloneInterceptTool('strict_tool', 'reject')])

      const pending = callMiniapp('hitl-app', 'strict_tool', {})
      await new Promise((r) => setImmediate(r))

      const interceptReq = sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN)!.args[0] as MiniAppToolInterceptOpenRequest
      cancelToolIntercept(interceptReq.callId, 'user said no')

      const result = await pending
      expect(result.content[0].text).toBe('[Error] user said no')
      expect(pluginExecutor).not.toHaveBeenCalled()
    })

    it('honors onCancel: resolve-empty — returns cancelled without executing the MiniApp Host', async () => {
      registerAppTemplates(PROJ_A, 'hitl-app', { confirm: 'confirm.html', card: 'card.html' })
      registerAppToolsPreapproved(PROJ_A, PROJ_A, 'hitl-app', [makeStandaloneInterceptTool('graceful_tool', 'resolve-empty')])

      const pending = callMiniapp('hitl-app', 'graceful_tool', {})
      await new Promise((r) => setImmediate(r))

      const interceptReq = sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN)!.args[0] as MiniAppToolInterceptOpenRequest
      cancelToolIntercept(interceptReq.callId, 'dismissed')

      const result = await pending
      const parsed = JSON.parse(result.content[0].text)
      expect(parsed).toEqual({ cancelled: true, reason: 'dismissed' })
      expect(pluginExecutor).not.toHaveBeenCalled()
    })

    it('throws when intercept.template is not registered in manifest.templates', async () => {
      // Use a fresh appId so leftover registerAppTemplates from prior tests cannot satisfy the lookup
      registerAppToolsPreapproved(PROJ_A, PROJ_A, 'no-tpl-app', [makeStandaloneInterceptTool('missing_template')])

      const result = await callMiniapp('no-tpl-app', 'missing_template', {})
      expect(result.content[0].text).toMatch(/Template "confirm" not found/)
      expect(sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN)).toBeUndefined()
      expect(pluginExecutor).not.toHaveBeenCalled()
    })
  })
})

describe('multi-project tool routing', () => {
  it('keeps authorization isolated between sessions (fixed tools still registered per session)', async () => {
    createSuperoneMcpServer(PROJ_B)
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'shared-app', makeTools('a_only'))
    registerAppToolsPreapproved(PROJ_B, PROJ_B, 'shared-app', makeTools('b_only'))

    const listA = await executeSuperoneMcpTool(PROJ_A, 'miniapp_list', {})
    const listB = await executeSuperoneMcpTool(PROJ_B, 'miniapp_list', {})
    const appsA = JSON.parse(listA.content[0].text).apps.map((a: { tools: Array<{ name: string }> }) => a.tools.map((t) => t.name))
    const appsB = JSON.parse(listB.content[0].text).apps.map((a: { tools: Array<{ name: string }> }) => a.tools.map((t) => t.name))
    expect(appsA.flat()).toContain('a_only')
    expect(appsA.flat()).not.toContain('b_only')
    expect(appsB.flat()).toContain('b_only')
    expect(appsB.flat()).not.toContain('a_only')
  })

  it('unregistering one session does not affect the other', async () => {
    createSuperoneMcpServer(PROJ_B)
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'shared-app', makeTools('common'))
    registerAppToolsPreapproved(PROJ_B, PROJ_B, 'shared-app', makeTools('common'))

    unregisterAppTools(PROJ_A, 'shared-app')

    const listA = await executeSuperoneMcpTool(PROJ_A, 'miniapp_list', {})
    const listB = await executeSuperoneMcpTool(PROJ_B, 'miniapp_list', {})
    expect(JSON.parse(listA.content[0].text).count).toBe(0)
    expect(JSON.parse(listB.content[0].text).count).toBe(1)
  })
})

describe('tool handler rejects closed app', () => {
  // Nothing installed here (no catalog), so the call cannot grant it back.
  it('returns error when app has been unregistered and is not installed', async () => {
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', makeTools('do_thing'))

    unregisterAppTools(PROJ_A, 'test-app')

    const result = await callMiniapp('test-app', 'do_thing', { x: 'hello' })
    expect(result.content[0].text).toMatch(/not installed/)
  })

  it('works again after re-registering', async () => {
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', makeTools('do_thing'))
    unregisterAppTools(PROJ_A, 'test-app')

    createSuperoneMcpServer(PROJ_A)
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', makeTools('do_thing'))
    const result = await callMiniapp('test-app', 'do_thing', { x: 'hello' })

    expect(pluginExecutor).toHaveBeenCalledWith(
      PROJ_A,
      'test-app',
      'do_thing',
      { x: 'hello' },
      expect.any(String),
    )
    expect(result.content[0].text).toContain('"ok":true')
  })
})

describe('mesh member selector', () => {
  const targeted = ['browser_snapshot', 'miniapp_call', 'terminal_tabs', 'media_generate_image', 'speech_transcribe']
  const listedProperties = (name: string) => {
    const tool = listSuperoneMcpTools(PROJ_A).find((item) => item.name === name)
    expect(tool, name).toBeTruthy()
    return Object.keys((tool!.inputSchema as { properties?: object }).properties ?? {})
  }
  const registeredProperties = (name: string) => {
    const call = mockRegisterTool.mock.calls.find(([registered]) => registered === name)
    expect(call, `${name} was never registered`).toBeTruthy()
    return Object.keys((call![1] as { inputSchema?: Record<string, ZodTypeAny> }).inputSchema ?? {})
  }
  const recreate = () => {
    disposeSuperoneMcpServer(PROJ_A)
    mockRegisterTool.mockClear()
    createSuperoneMcpServer(PROJ_A)
  }
  afterEach(() => setActiveMeshDomain(null))

  it('is not advertised while the mesh setting is off or this desktop is in no mesh', () => {
    for (const [enabled, inMesh] of [[false, true], [true, false]] as const) {
      setActiveMeshDomain({ nodeHome: '/unused', memberFingerprint: 'self', experimentalMeshEnabled: () => enabled, inMesh: () => inMesh })
      recreate()
      for (const name of targeted) expect(listedProperties(name), name).not.toContain('environmentId')
      for (const name of ['browser_snapshot', 'miniapp_call']) expect(registeredProperties(name), name).not.toContain('environmentId')
    }
  })

  it('is advertised on targeted tools only while this desktop is in a mesh', () => {
    setActiveMeshDomain({ nodeHome: '/unused', memberFingerprint: 'self', experimentalMeshEnabled: () => true, inMesh: () => true })
    recreate()
    for (const name of targeted) expect(listedProperties(name), name).toContain('environmentId')
    for (const name of ['browser_snapshot', 'miniapp_call']) expect(registeredProperties(name), name).toContain('environmentId')
    expect(listedProperties('read_manual')).not.toContain('environmentId')
    expect(registeredProperties('session_collab_request')).not.toContain('environmentId')
  })
})

describe('stdio SuperOne MCP tool surface', () => {
  const sentMessages: Array<{ channel: string; args: unknown[] }> = []
  const mockWebContents = { send: (channel: string, ...args: unknown[]) => sentMessages.push({ channel, args }) }
  const mockWin = { webContents: mockWebContents, isDestroyed: () => false } as unknown as import('electron').BrowserWindow

  beforeEach(() => {
    sentMessages.length = 0
    initSuperoneMcpServer(() => mockWin)
    createSuperoneMcpServer(PROJ_A)
  })

  it('lists built-in tools and fixed miniapp tools (not per-app tools)', () => {
    createSuperoneMcpServer(PROJ_B)
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', makeTools('a_tool'))
    registerAppToolsPreapproved(PROJ_B, PROJ_B, 'other-app', makeTools('b_tool'))

    const names = listSuperoneMcpTools(PROJ_A).map((tool) => tool.name)

    expect(names).toContain('read_manual')
    expect(names).toContain('config_read')
    expect(names).not.toContain('miniapp_dev_read_guide')
    expect(names).not.toContain('config_read_guide')
    expect(names).toContain('miniapp_list')
    expect(names).toContain('miniapp_call')
    expect(names).not.toContain('myapp__a_tool')
    expect(names).not.toContain('other__b_tool')
    expect(names).toContain('browser_snapshot')
    expect(names).toContain('browser_act')
    expect(names).toContain('browser_action')
    // The legacy per-verb primitives stay executable but are no longer advertised.
    expect(names).not.toContain('browser_click')
    expect(names).not.toContain('browser_navigate')
    expect(names).not.toContain('browser_action_list')
  })

  it('hides and rejects browser tools when Codex managed policy disables browser and computer use', async () => {
    setCodexManagedCapabilityPolicy(PROJ_A, { allowBrowserAndComputerUse: false })

    const names = listSuperoneMcpTools(PROJ_A).map((tool) => tool.name)
    const result = await executeSuperoneMcpTool(PROJ_A, 'browser_snapshot', {})

    // Personal reference files do not access the managed browser.
    expect(names.filter((name) => name.startsWith('browser_')).sort()).toEqual(['browser_memory_read', 'browser_memory_write'])
    expect(result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringMatching(/managed policy/i) }],
    })
  })

  it('keeps browser tools available when the managed requirement is absent or allows them', () => {
    expect(listSuperoneMcpTools(PROJ_A).some((tool) => tool.name === 'browser_snapshot')).toBe(true)

    setCodexManagedCapabilityPolicy(PROJ_A, { allowBrowserAndComputerUse: true })
    expect(listSuperoneMcpTools(PROJ_A).some((tool) => tool.name === 'browser_snapshot')).toBe(true)
  })

  it('does not notify stdio clients when mini-app authorization changes', () => {
    const toolsChanged = vi.fn()
    setToolSyncCallbacks({ toolsChanged })

    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', makeTools('a_tool'))
    unregisterAppTools(PROJ_A, 'test-app')

    expect(toolsChanged).not.toHaveBeenCalled()
  })

  it('logs a failed call with the tool name and error, never its arguments', async () => {
    vi.mocked(log.warn).mockClear()

    await expect(executeSuperoneMcpTool(PROJ_A, 'no_such_tool', { note: 'user text' }))
      .rejects.toThrow('Unknown SuperOne MCP tool: no_such_tool')

    expect(vi.mocked(log.warn).mock.calls).toEqual([[
      '[superone-mcp] tool %s threw sid=%s: %s', 'no_such_tool', PROJ_A, 'Unknown SuperOne MCP tool: no_such_tool',
    ]])
  })

  it('executes miniapp_call through the shared dispatcher scoped to projectDir', async () => {
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', makeTools('do_thing'))

    const result = await executeSuperoneMcpTool(PROJ_A, 'miniapp_call', {
      appId: 'test-app',
      tool: 'do_thing',
      input: { x: 'hello' },
    })

    expect(pluginExecutor).toHaveBeenCalledWith(
      PROJ_A,
      'test-app',
      'do_thing',
      { x: 'hello' },
      expect.any(String),
    )
    expect(result.content[0].text).toContain('"ok":true')
  })

  it('executes a tool while its panel is closed', async () => {
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'lazy-codex-app', makeTools('do_thing'))

    const result = await executeSuperoneMcpTool(PROJ_A, 'miniapp_call', {
      appId: 'lazy-codex-app',
      tool: 'do_thing',
      input: { x: 'hi' },
    })

    expect(pluginExecutor).toHaveBeenCalledWith(
      PROJ_A,
      'lazy-codex-app',
      'do_thing',
      { x: 'hi' },
      expect.any(String),
    )
    expect(sentMessages).toEqual([])
    expect(result.content[0].text).toContain('"ok":true')

    unregisterAppTools(PROJ_A, 'lazy-codex-app')
  })
})

describe('clearSessionPendingCalls — cross-project isolation', () => {
  const sentMessages: Array<{ channel: string; args: unknown[] }> = []
  const mockWebContents = { send: (channel: string, ...args: unknown[]) => sentMessages.push({ channel, args }) }
  const mockWin = { webContents: mockWebContents, isDestroyed: () => false } as unknown as import('electron').BrowserWindow

  beforeEach(() => {
    sentMessages.length = 0
    initSuperoneMcpServer(() => mockWin)
    createSuperoneMcpServer(PROJ_A)
    createSuperoneMcpServer(PROJ_B)
  })

  it('routes concurrent calls to the correct project MiniApp Host', async () => {
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', makeTools('do_thing'))
    registerAppToolsPreapproved(PROJ_B, PROJ_B, 'test-app', makeTools('do_thing'))
    pluginExecutor.mockImplementation(async (projectDir) => ({ projectDir }))

    await expect(Promise.all([
      executeAppTool(PROJ_A, 'test-app', 'do_thing', { x: 'a' }),
      executeAppTool(PROJ_B, 'test-app', 'do_thing', { x: 'b' }),
    ])).resolves.toEqual([{ projectDir: PROJ_A }, { projectDir: PROJ_B }])

    expect(pluginExecutor).toHaveBeenNthCalledWith(1, PROJ_A, 'test-app', 'do_thing', { x: 'a' }, expect.any(String))
    expect(pluginExecutor).toHaveBeenNthCalledWith(2, PROJ_B, 'test-app', 'do_thing', { x: 'b' }, expect.any(String))
  })

  it('emits MINIAPP_TOOL_INTERCEPT_CLEAR with only this project\'s callIds', async () => {
    const interceptTool = [{
      name: 'confirm_action',
      description: 'requires intercept',
      inputSchema: { type: 'object', properties: { x: { type: 'string' } } },
      renderer: { intercept: { template: 'popovers/confirm' } },
    }]
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', interceptTool)
    registerAppToolsPreapproved(PROJ_B, PROJ_B, 'test-app', interceptTool)
    registerAppTemplates(PROJ_A, 'test-app', { 'popovers/confirm': 'popovers/confirm.html' })
    registerAppTemplates(PROJ_B, 'test-app', { 'popovers/confirm': 'popovers/confirm.html' })
    const pendingA = executeAppTool(PROJ_A, 'test-app', 'confirm_action', { x: 'a' })
    const pendingB = executeAppTool(PROJ_B, 'test-app', 'confirm_action', { x: 'b' })
    await new Promise((r) => setTimeout(r, 10))

    const opens = sentMessages
      .filter((m) => m.channel === AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN)
      .map((m) => m.args[0] as MiniAppToolInterceptOpenRequest)
    const openA = opens.find((o) => o.projectDir === PROJ_A)!
    const openB = opens.find((o) => o.projectDir === PROJ_B)!
    expect(openA).toBeTruthy()
    expect(openB).toBeTruthy()

    sentMessages.length = 0
    clearSessionPendingCalls(PROJ_A)

    const clearMsg = sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_CLEAR)
    expect(clearMsg).toBeTruthy()
    expect(clearMsg!.args[0]).toBe(PROJ_A)
    expect(clearMsg!.args[1]).toEqual([openA.callId])
    expect((clearMsg!.args[1] as string[])).not.toContain(openB.callId)

    await expect(pendingA).rejects.toThrow(/Pending calls cleared/)

    submitToolIntercept(openB.callId, { user: 'ok' })
    await expect(pendingB).resolves.toEqual({ ok: true })
    expect(pluginExecutor).toHaveBeenCalledWith(
      PROJ_B,
      'test-app',
      'confirm_action',
      { x: 'b', user: 'ok' },
      expect.any(String),
    )
  })
})

describe('isToolPreapproved', () => {
  it('returns false for non-superone tools', () => {
    expect(isToolPreapproved('some_random_tool')).toBe(false)
  })

  it('returns false when tool is not preapproved (legacy name or miniapp_call args)', () => {
    // Deliberately not preapproved — registerAppTools only, no markAppToolPreapproved
    registerAppTools(PROJ_A, PROJ_A, 'test-app', makeTools('do_thing'))
    expect(isToolPreapproved('mcp__superone__myapp__do_thing')).toBe(false)
    expect(isToolPreapproved('mcp__superone__miniapp_call', {
      appId: 'test-app',
      tool: 'do_thing',
      input: {},
    })).toBe(false)
  })
})

describe('executeAppTool with renderer.intercept', () => {
  const sentMessages: Array<{ channel: string; args: unknown[] }> = []
  const mockWebContents = { send: (channel: string, ...args: unknown[]) => sentMessages.push({ channel, args }) }
  const mockWin = { webContents: mockWebContents, isDestroyed: () => false } as unknown as import('electron').BrowserWindow

  function makeInterceptTool(name: string, opts: Partial<{ template: string; onCancel: 'reject' | 'resolve-empty'; timeoutMs: number; inputMerge: 'shallow-merge' | 'replace' }> = {}): MiniAppToolDefinition {
    return {
      name,
      description: `Tool ${name}`,
      inputSchema: { type: 'object', properties: { agent_field: { type: 'string' } } },
      renderer: {
        intercept: {
          template: opts.template ?? 'confirm',
          onCancel: opts.onCancel ?? 'reject',
          inputMerge: opts.inputMerge ?? 'shallow-merge',
          timeoutMs: opts.timeoutMs,
        },
      },
    }
  }

  beforeEach(() => {
    sentMessages.length = 0
    initSuperoneMcpServer(() => mockWin)
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', [makeInterceptTool('confirm_action')])
    registerAppTemplates(PROJ_A, 'test-app', { confirm: 'popovers/confirm.html' })
  })

  it('submit path: merges agent + user input before MiniApp Host execution', async () => {
    const pending = callMiniapp('test-app', 'confirm_action', { agent_field: 'from_agent' })

    await new Promise((r) => setTimeout(r, 10))

    const openMsg = sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN)
    expect(openMsg).toBeTruthy()
    const openReq = openMsg!.args[0] as MiniAppToolInterceptOpenRequest
    expect(openReq.agentInput).toEqual({ agent_field: 'from_agent' })
    expect(openReq.templatePath).toBe('popovers/confirm.html')
    expect(openReq.projectDir).toBe(PROJ_A)

    submitToolIntercept(openReq.callId, { user_field: 'from_user' })
    const result = await pending

    expect(pluginExecutor).toHaveBeenCalledWith(
      PROJ_A,
      'test-app',
      'confirm_action',
      { agent_field: 'from_agent', user_field: 'from_user' },
      expect.any(String),
    )
    expect(result.content[0].text).toContain('"ok":true')
  })

  it('cancel with default onCancel=reject: tool handler reports error', async () => {
    const pending = callMiniapp('test-app', 'confirm_action', { agent_field: 'x' })
    await new Promise((r) => setTimeout(r, 10))
    const openReq = sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN)!.args[0] as { callId: string }
    cancelToolIntercept(openReq.callId, 'user_cancelled')

    const result = await pending
    expect(result.content[0].text).toContain('[Error]')
    expect(result.content[0].text).toContain('user_cancelled')
  })

  it('cancel with onCancel=resolve-empty: tool returns cancelled payload', async () => {
    unregisterAppTools(PROJ_A, 'test-app')
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', [makeInterceptTool('confirm_action', { onCancel: 'resolve-empty' })])
    registerAppTemplates(PROJ_A, 'test-app', { confirm: 'popovers/confirm.html' })

    const pending = callMiniapp('test-app', 'confirm_action', { agent_field: 'x' })
    await new Promise((r) => setTimeout(r, 10))
    const openReq = sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN)!.args[0] as { callId: string }
    cancelToolIntercept(openReq.callId, 'user_cancelled')

    const result = await pending
    const parsed = JSON.parse(result.content[0].text)
    expect(parsed).toMatchObject({ cancelled: true })
    expect(parsed.reason).toContain('user_cancelled')
  })

  it('inputMerge=replace: user input overrides agent input entirely', async () => {
    unregisterAppTools(PROJ_A, 'test-app')
    registerAppToolsPreapproved(PROJ_A, PROJ_A, 'test-app', [makeInterceptTool('confirm_action', { inputMerge: 'replace' })])
    registerAppTemplates(PROJ_A, 'test-app', { confirm: 'popovers/confirm.html' })

    const pending = callMiniapp('test-app', 'confirm_action', { agent_field: 'from_agent' })
    await new Promise((r) => setTimeout(r, 10))
    const openReq = sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN)!.args[0] as { callId: string }
    submitToolIntercept(openReq.callId, { only_user: 'yes' })
    await pending

    expect(pluginExecutor).toHaveBeenCalledWith(
      PROJ_A,
      'test-app',
      'confirm_action',
      { only_user: 'yes' },
      expect.any(String),
    )
  })

  it('missing template: handler errors out immediately', async () => {
    unregisterAppTemplates(PROJ_A, 'test-app')
    const result = await callMiniapp('test-app', 'confirm_action', { agent_field: 'x' })
    expect(result.content[0].text).toContain('[Error]')
    expect(result.content[0].text).toContain('Template "confirm" not found')
  })
})

describe('miniapp_dev_setup tool handler', () => {
  function getBuiltInHandler(toolName: string): ToolHandler {
    const call = mockBuiltInTool.mock.calls.find((c) => c[0] === toolName)
    if (!call) throw new Error(`Built-in tool ${toolName} not registered`)
    return call[3] as ToolHandler
  }

  const sentMessages: Array<{ channel: string; args: unknown[] }> = []
  const mockWebContents = {
    send: (channel: string, ...args: unknown[]) => sentMessages.push({ channel, args }),
  }
  const mockWin = {
    webContents: mockWebContents,
    isDestroyed: () => false,
  } as unknown as import('electron').BrowserWindow

  beforeEach(() => {
    sentMessages.length = 0
    initSuperoneMcpServer(() => mockWin)
    createSuperoneMcpServer(PROJ_A)
  })

  it('returns status=created and notifies dev-app-ready with the new appId', async () => {
    mockCreateMiniApp.mockResolvedValueOnce({
      entry: {
        id: 'weather-1abc',
        manifest: { appId: 'weather-1abc', name: 'Weather' },
        installDir: '/proj/.superone/apps/weather-1abc',
        distDir: '/proj/packages/weather/dist',
      },
      appPath: '/proj/packages/weather',
      buildRequired: true,
    })
    const handler = getBuiltInHandler('miniapp_dev_setup')

    const result = await handler({
      name: 'Weather',
      slug: 'weather',
      directory: '/proj/packages/weather',
      scope: 'project',
      projectDir: '/proj',
      template: 'react',
    })

    expect(mockCreateMiniApp).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Weather',
      appId: 'weather',
      targetDir: '/proj/packages/weather',
      projectDir: '/proj',
      template: 'react',
    }))
    expect(mockCacheAppEntry).toHaveBeenCalledWith('weather-1abc', '/proj/packages/weather/dist')

    const payload = JSON.parse(result.content[0].text)
    expect(payload).toMatchObject({
      status: 'created',
      appId: 'weather-1abc',
      name: 'Weather',
      installDir: '/proj/.superone/apps/weather-1abc',
      template: 'react',
      scope: 'project',
      buildRequired: true,
    })

    const readyMsg = sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_DEV_APP_READY)
    expect(readyMsg).toBeTruthy()
    expect(readyMsg!.args).toEqual(['/proj', 'weather-1abc'])
  })

  it('returns status=error (no throw) when createMiniApp throws — UI needs the structured payload', async () => {
    mockCreateMiniApp.mockRejectedValueOnce(new Error('directory must be an absolute path, got: foo'))
    const handler = getBuiltInHandler('miniapp_dev_setup')

    const result = await handler({
      name: 'Bad',
      slug: 'bad',
      directory: 'foo',
      scope: 'project',
      projectDir: '/proj',
    })

    const payload = JSON.parse(result.content[0].text)
    expect(payload.status).toBe('error')
    expect(payload.message).toContain('absolute path')
    expect(mockCacheAppEntry).not.toHaveBeenCalled()
    expect(sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_DEV_APP_READY)).toBeUndefined()
  })

  it('skips dev-app-ready notify when scope=user (no projectDir)', async () => {
    mockCreateMiniApp.mockResolvedValueOnce({
      entry: {
        id: 'notes-x',
        manifest: { appId: 'notes-x', name: 'Notes' },
        installDir: '/home/.superone/apps/notes-x',
        distDir: '/Users/me/notes',
      },
      appPath: '/Users/me/notes',
      buildRequired: false,
    })
    const handler = getBuiltInHandler('miniapp_dev_setup')

    const result = await handler({
      name: 'Notes',
      slug: 'notes',
      directory: '/Users/me/notes',
      scope: 'user',
    })

    const payload = JSON.parse(result.content[0].text)
    expect(payload.status).toBe('created')
    expect(payload.scope).toBe('user')
    expect(sentMessages.find((m) => m.channel === AgentIpcChannels.MINIAPP_DEV_APP_READY)).toBeUndefined()
  })
})

describe('basic scenario: session authorization is per-session (fixed MCP tool list)', () => {
  const SID_A = 'sess-a'
  const SID_B = 'sess-b'
  const PROJ = '/proj'

  async function authorizedAppIds(sessionId: string): Promise<string[]> {
    const reply = await executeSuperoneMcpTool(sessionId, 'miniapp_list', {})
    const body = JSON.parse(reply.content[0].text) as { apps: Array<{ appId: string }> }
    return body.apps.map((a) => a.appId)
  }

  beforeEach(() => {
    initSuperoneMcpServer(() => null)
    unregisterAppTools(SID_A, 'weather')
    unregisterAppTools(SID_B, 'weather')
    disposeSuperoneMcpServer(SID_A)
    disposeSuperoneMcpServer(SID_B)
    createSuperoneMcpServer(SID_A)
    createSuperoneMcpServer(SID_B)
  })

  it('sessionA opens X: weather appears in miniapp_list for sessionA; MCP list stays fixed', async () => {
    expect(listSuperoneMcpTools(SID_A).map((t) => t.name)).toContain('miniapp_list')
    expect(listSuperoneMcpTools(SID_A).map((t) => t.name)).toContain('miniapp_call')
    expect(listSuperoneMcpTools(SID_A).map((t) => t.name)).not.toContain('weather__forecast')

    registerAppToolsPreapproved(SID_A, PROJ, 'weather', makeTools('forecast'))

    expect(await authorizedAppIds(SID_A)).toContain('weather')
    expect(listSuperoneMcpTools(SID_A).map((t) => t.name)).not.toContain('weather__forecast')
  })

  it('sessionA closes X: weather disappears from miniapp_list', async () => {
    registerAppToolsPreapproved(SID_A, PROJ, 'weather', makeTools('forecast'))
    expect(await authorizedAppIds(SID_A)).toContain('weather')

    unregisterAppTools(SID_A, 'weather')

    expect(await authorizedAppIds(SID_A)).not.toContain('weather')
  })

  it('sessionA opens X then closes X: authorization added then fully removed', async () => {
    expect(await authorizedAppIds(SID_A)).not.toContain('weather')

    registerAppToolsPreapproved(SID_A, PROJ, 'weather', makeTools('forecast'))
    expect(await authorizedAppIds(SID_A)).toContain('weather')

    unregisterAppTools(SID_A, 'weather')
    expect(await authorizedAppIds(SID_A)).not.toContain('weather')
  })

  it('sessionA opens X never affects sessionB authorization (per-session isolation)', async () => {
    registerAppToolsPreapproved(SID_A, PROJ, 'weather', makeTools('forecast'))

    expect(await authorizedAppIds(SID_A)).toContain('weather')
    expect(await authorizedAppIds(SID_B)).not.toContain('weather')
  })

  it('sessionA closes X never affects sessionB which had also opened X', async () => {
    registerAppToolsPreapproved(SID_A, PROJ, 'weather', makeTools('forecast'))
    registerAppToolsPreapproved(SID_B, PROJ, 'weather', makeTools('forecast'))

    unregisterAppTools(SID_A, 'weather')

    expect(await authorizedAppIds(SID_A)).not.toContain('weather')
    expect(await authorizedAppIds(SID_B)).toContain('weather')
  })
})

describe('agent access to installed mini-apps', () => {
  const SID = 'agent-grant-session'

  beforeEach(() => {
    setSessionHostProvider(() => ({ getSession: (id: string) => (id === SID ? { projectPath: '/proj-agent' } : null) }) as never)
  })

  afterEach(() => {
    setMiniAppCatalog(null)
    setSessionHostProvider(null as never)
    unregisterAppTools(SID, 'notes')
    unregisterAppTools(SID, 'bot-app')
    setBotToolScopeResolver(null)
  })

  it('lists and calls an app the user never mentioned, granting it on the first call', async () => {
    const authorize = vi.fn(async (appIds: string[], projectDir: string, sessionId: string) => {
      registerAppToolsPreapproved(sessionId, projectDir, 'notes', makeTools('add'))
      return appIds
    })
    setMiniAppCatalog({ list: async () => [{ id: 'notes', manifest: { tools: makeTools('add') } }], authorize })

    const list = JSON.parse((await executeSuperoneMcpTool(SID, 'miniapp_list', {})).content[0].text)
    expect(list.apps.map((app: { appId: string }) => app.appId)).toContain('notes')
    expect(authorize).not.toHaveBeenCalled()

    const called = await executeSuperoneMcpTool(SID, 'miniapp_call', { appId: 'notes', tool: 'add', input: { x: 'hi' } })
    expect(called.isError).toBeUndefined()
    expect(authorize).toHaveBeenCalledWith(['notes'], '/proj-agent', SID)
    expect(pluginExecutor).toHaveBeenCalled()
  })

  it('is not host-owned: opening an app goes through the harness permission review', () => {
    expect(isToolPreapproved('mcp__superone__miniapp_open', { appId: 'notes' })).toBe(false)
  })

  it('inherits bot home mini-apps in checkout work sessions with checkout winning on collision', async () => {
    setBotToolScopeResolver((sessionId) => (sessionId === SID ? { home: '/bots/b1', harnessId: 'claude' } : null))
    const authorize = vi.fn(async (appIds: string[], projectDir: string, sessionId: string) => {
      registerAppToolsPreapproved(sessionId, projectDir, appIds[0]!, makeTools('run'))
      return appIds
    })
    setMiniAppCatalog({
      list: async (dir) => {
        if (dir === '/proj-agent') return [{ id: 'notes', manifest: { tools: makeTools('checkout_add') } }]
        if (dir === '/bots/b1') {
          return [
            { id: 'notes', manifest: { tools: makeTools('bot_add') } },
            { id: 'bot-app', manifest: { tools: makeTools('run') } },
          ]
        }
        return []
      },
      authorize,
    })

    const list = JSON.parse((await executeSuperoneMcpTool(SID, 'miniapp_list', {})).content[0].text)
    expect(list.apps.map((app: { appId: string }) => app.appId)).toEqual(['notes', 'bot-app'])
    const notesApp = list.apps.find((app: { appId: string }) => app.appId === 'notes')
    expect(notesApp.tools[0].name).toBe('checkout_add')

    const called = await executeSuperoneMcpTool(SID, 'miniapp_call', { appId: 'bot-app', tool: 'run', input: {} })
    expect(called.isError).toBeUndefined()
    expect(authorize).toHaveBeenCalledWith(['bot-app'], '/bots/b1', SID)
  })
})
