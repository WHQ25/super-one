import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  agent,
  ClientContext,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type Stream,
} from '@agentclientprotocol/sdk'
import { spawnAcpProcess } from '@superone/acp/process'
import { resolveDesktopGrokLaunch } from '../harness/grok-launch'
import { openGrokAuthConnection } from './grok-auth-connection'
vi.mock('@superone/acp/process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@superone/acp/process')>()),
  spawnAcpProcess: vi.fn(),
}))
vi.mock('../harness/grok-launch', () => ({ resolveDesktopGrokLaunch: vi.fn() }))
import { createDesktopAcpRuntime } from './desktop-acp-runtime'
import {
  XAI_AUTH_GET_URL,
  XAI_CONSENT_RECORD,
  XAI_MCP_ELICIT,
  XAI_RECAP,
  XAI_SCHEDULED_TASK_INJECT_PROMPT,
  XAI_YOLO_MODE_CHANGED,
  xaiExtWireMethod,
} from '@superone/acp/acp-xai-extensions'
import { XAI_UPDATE_MCP_SERVERS } from '@superone/acp/acp-xai-mcp-status'
import {
  XAI_COMPACT_CONVERSATION,
  XAI_INTERJECT,
  XAI_REWIND_EXECUTE,
} from '@superone/acp/acp-xai-session-ops'
import { setSuperoneMcpBridgeRuntime } from '../mcp/superone-mcp-stdio-state'
import { deriveSuperoneMcpSessionToken } from '../mcp/superone-mcp-auth'
import { ACP_SYSTEM_PROMPT_BLOCK } from '../agent/superone-system-prompt'
import { acpHostContextText } from '@superone/acp/acp-host-context'
import type { AgentEvent } from '@superone/shared/agent-types'
import { withTempSuperoneHome } from '../../test/fixtures/temp-superone-home'

import { XAI_SUGGEST_PROMPT } from '@superone/shared/grok-suggest-prompt'

withTempSuperoneHome()

// Grok routes x.ai methods only under the `_` wire prefix; the bare name is
// rejected with `Method not found`. The in-process test agent mirrors the real
// agent by registering the same wire names SuperOne must send.
const XAI_AUTH_GET_URL_WIRE = xaiExtWireMethod(XAI_AUTH_GET_URL)
const XAI_RECAP_WIRE = xaiExtWireMethod(XAI_RECAP)
const XAI_YOLO_MODE_CHANGED_WIRE = xaiExtWireMethod(XAI_YOLO_MODE_CHANGED)
const XAI_CONSENT_RECORD_WIRE = xaiExtWireMethod(XAI_CONSENT_RECORD)
const XAI_INTERJECT_WIRE = xaiExtWireMethod(XAI_INTERJECT)
const XAI_COMPACT_WIRE = xaiExtWireMethod(XAI_COMPACT_CONVERSATION)
const XAI_REWIND_EXECUTE_WIRE = xaiExtWireMethod(XAI_REWIND_EXECUTE)
const XAI_SUGGEST_PROMPT_WIRE = xaiExtWireMethod(XAI_SUGGEST_PROMPT)

vi.mock('../logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}))

vi.mock('../agent/resolve-cli', () => ({
  getNodeRuntime: () => ({ executable: '/fake/node', env: { NODE_FAKE: '1' } }),
}))

// Isolate session/new MCP list from the developer's real ~/.claude.json MCP configs.
vi.mock('../mcp/mcp-config-service', () => ({
  listMcpConfigs: vi.fn(() => []),
}))

interface CapturedRequests {
  initialize?: Record<string, unknown>
  newSession: Record<string, unknown> | null
  prompts: Array<Array<{ type: string; text?: string }>>
  promptMetas?: Array<Record<string, unknown> | null | undefined>
  notifications: Array<{ method: string; params: unknown }>
  setModelRequests?: Array<Record<string, unknown>>
}

interface CapturedLoad {
  loads: Array<Record<string, unknown>>
  news: number
}

function makeEchoAgentStream(
  captured?: CapturedRequests,
  agentCapabilities: Record<string, unknown> = {},
  loadCapture?: CapturedLoad,
): { stream: Stream; dispose: () => void } {
  if (captured && !captured.notifications) captured.notifications = []
  const agentApp = agent({ name: 'test-agent' })
    .onRequest(methods.agent.initialize, async (ctx) => {
      if (captured) captured.initialize = ctx.params as Record<string, unknown>
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities,
      }
    })
    .onRequest(methods.agent.session.new, async (ctx) => {
      if (captured) captured.newSession = ctx.params as Record<string, unknown>
      if (loadCapture) loadCapture.news += 1
      return { sessionId: 'test-session-1' }
    })
    .onRequest(methods.agent.session.load, async (ctx) => {
      if (loadCapture) loadCapture.loads.push(ctx.params as Record<string, unknown>)
      // Replay a historical chunk then return (client drains before normal pump).
      await ctx.client.notify(methods.client.session.update, {
        sessionId: ctx.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'replayed-history' },
        },
      })
      return {
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: 'm1',
            options: [{ value: 'm1', name: 'Model 1' }],
          },
        ],
      }
    })
    .onRequest(methods.agent.session.prompt, async (ctx) => {
      if (captured) {
        captured.prompts.push(ctx.params.prompt as Array<{ type: string; text?: string }>)
        captured.promptMetas = captured.promptMetas ?? []
        captured.promptMetas.push((ctx.params as { _meta?: Record<string, unknown> | null })._meta)
      }
      await ctx.client.notify(methods.client.session.update, {
        sessionId: ctx.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'echo-ok' },
        },
      })
      return { stopReason: 'end_turn' as const }
    })
    .onNotification(methods.agent.session.cancel, async () => {})
    // Custom methods need an explicit params parser (same pattern as client onRequest).
    .onNotification(
      XAI_YOLO_MODE_CHANGED_WIRE,
      (raw: unknown) => raw,
      async (ctx) => {
        if (captured) {
          captured.notifications.push({ method: XAI_YOLO_MODE_CHANGED_WIRE, params: ctx.params })
        }
      },
    )
    .onRequest(
      'session/set_model',
      (raw: unknown) => raw,
      async (ctx) => {
        if (captured) {
          captured.setModelRequests = captured.setModelRequests ?? []
          captured.setModelRequests.push(ctx.params as Record<string, unknown>)
        }
        return {}
      },
    )
    .onRequest(methods.agent.session.setMode, async () => ({}))
    .onRequest(
      XAI_SUGGEST_PROMPT_WIRE,
      (raw: unknown) => raw,
      async (ctx) => {
        const params = ctx.params as { generation?: number }
        return { suggestion: null, generation: params.generation ?? 0 }
      },
    )

  const clientToAgent = new TransformStream<Uint8Array>()
  const agentToClient = new TransformStream<Uint8Array>()

  const agentStream = ndJsonStream(agentToClient.writable, clientToAgent.readable)
  agentApp.connect(agentStream)

  const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
  const safeClose = (w: WritableStream<Uint8Array>) => {
    try {
      if (!w.locked) void w.close().catch(() => undefined)
    } catch { /* ignore */ }
  }
  return {
    stream: clientStream,
    dispose: () => {
      safeClose(clientToAgent.writable)
      safeClose(agentToClient.writable)
    },
  }
}

describe('createAcpRuntime (in-process agent)', () => {
  it.each([
    ['grok-build', false, false],
    ['opencode', true, true],
  ])('advertises local delegation capabilities for %s', async (agentId, terminal, hostFs) => {
    const captured: CapturedRequests = { newSession: null, prompts: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: {
        agentId,
        command: 'unused',
        defaultCwd: '/tmp/proj',
      },
      permission: {
        request: async () => ({ outcome: { outcome: 'cancelled' } }),
      },
      streamFactory: async () => makeEchoAgentStream(captured),
    })

    await runtime.close()
    await new Promise((r) => setTimeout(r, 0))

    expect(captured.initialize?.clientCapabilities).toMatchObject({
      terminal,
      fs: { readTextFile: hostFs, writeTextFile: hostFs },
    })
    expect(captured.initialize?._meta).toMatchObject({
      askUserQuestion: true,
      exitPlanMode: true,
      clientIdentifier: 'superone',
    })
    expect((captured.initialize?.clientCapabilities as { _meta?: unknown } | undefined)?._meta).toBeUndefined()
    const clientInfo = captured.initialize?.clientInfo as { name?: string; version?: string }
    expect(clientInfo?.name).toBe('superone')
    expect(clientInfo?.version).toMatch(/^\d+\.\d+/)
    expect(clientInfo?.version).not.toBe('0.0.0')
  })

  it('uses the same resolved Grok executable and arguments for chat and account login', async () => {
    vi.mocked(resolveDesktopGrokLaunch).mockReturnValue({ command: '/resolved/grok', args: ['agent', 'stdio', '--custom'], source: 'path' })
    vi.mocked(spawnAcpProcess).mockClear()
    for (let i = 0; i < 2; i++) {
      vi.mocked(spawnAcpProcess).mockReturnValueOnce({
        stream: makeEchoAgentStream().stream, child: {} as never,
        kill: vi.fn(async () => {}), closed: new Promise(() => {}),
      })
    }
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
    })
    await runtime.close()
    const login = await openGrokAuthConnection()
    await login?.close()
    expect(spawnAcpProcess).toHaveBeenCalledTimes(2)
    for (const [launch] of vi.mocked(spawnAcpProcess).mock.calls) {
      expect(launch).toMatchObject({ command: '/resolved/grok', args: ['agent', 'stdio', '--custom'] })
    }
  })

  it('skips interactive grok.com auth when cached_token is advertised', async () => {
    const authCalls: string[] = []
    const getUrlCalls: unknown[] = []
    const agentApp = agent({ name: 'auth-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
        authMethods: [{ id: 'cached_token' }, { id: 'grok.com' }],
        _meta: { defaultAuthMethodId: 'cached_token' },
      }))
      .onRequest(methods.agent.authenticate, async (ctx) => {
        authCalls.push(String((ctx.params as { methodId?: string }).methodId))
        return {}
      })
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'auth-session' }))
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(XAI_AUTH_GET_URL_WIRE, (raw: unknown) => raw, async (ctx) => {
        getUrlCalls.push(ctx.params)
        return { auth_url: 'https://grok.com/device' }
      })
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({
        stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
        dispose: () => {},
      }),
    })
    expect(authCalls).toEqual(['cached_token'])
    expect(getUrlCalls.length).toBeLessThanOrEqual(1)
    await runtime.close()
  })

  it('redirects missing credentials to Grok settings without starting login', async () => {
    const authenticate = vi.fn(async () => ({}))
    const createSession = vi.fn(async () => ({ sessionId: 'unused' }))
    const app = agent({ name: 'signed-out' })
      .onRequest(methods.agent.initialize, async () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: {}, authMethods: [{ id: 'grok.com' }] }))
      .onRequest(methods.agent.authenticate, authenticate)
      .onRequest(methods.agent.session.new, createSession)
    const outgoing = new TransformStream<Uint8Array>()
    const incoming = new TransformStream<Uint8Array>()
    app.connect(ndJsonStream(incoming.writable, outgoing.readable))
    await expect(createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({ stream: ndJsonStream(outgoing.writable, incoming.readable), dispose: () => {} }),
    })).rejects.toThrow(/Settings → Harnesses → Grok → Account/)
    expect(authenticate).not.toHaveBeenCalled()
    expect(createSession).not.toHaveBeenCalled()
  })

  it('parses sessionRecap from initialize and requests x.ai/recap', async () => {
    const recapCalls: Array<Record<string, unknown>> = []
    const agentApp = agent({ name: 'recap-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
        _meta: { sessionRecap: true },
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'recap-session' }))
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(
        XAI_RECAP_WIRE,
        (raw: unknown) => raw,
        async (ctx) => {
          recapCalls.push(ctx.params as Record<string, unknown>)
          return { ok: true }
        },
      )
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({
        stream: clientStream,
        dispose: () => {
          try { void clientToAgent.writable.close().catch(() => undefined) } catch { /* */ }
          try { void agentToClient.writable.close().catch(() => undefined) } catch { /* */ }
        },
      }),
    })
    expect(runtime.isSessionRecapAvailable()).toBe(true)
    await runtime.requestRecap(true)
    expect(recapCalls).toEqual([{ sessionId: 'recap-session', auto: true }])
    await runtime.close()
  })

  it('sends interject / compact / rewind execute on the _x.ai wire', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const agentApp = agent({ name: 'ops-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'ops-session' }))
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(XAI_INTERJECT_WIRE, (raw: unknown) => raw, async (ctx) => {
        calls.push({ method: 'interject', params: ctx.params as Record<string, unknown> })
        return { status: 'queued' }
      })
      .onRequest(XAI_COMPACT_WIRE, (raw: unknown) => raw, async (ctx) => {
        calls.push({ method: 'compact', params: ctx.params as Record<string, unknown> })
        return {}
      })
      .onRequest(XAI_REWIND_EXECUTE_WIRE, (raw: unknown) => raw, async (ctx) => {
        calls.push({ method: 'rewind', params: ctx.params as Record<string, unknown> })
        return { success: true, mode: 'conversation_only', revertedFiles: [], cleanFiles: [], conflicts: [] }
      })
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({
        stream: clientStream,
        dispose: () => {
          try { void clientToAgent.writable.close().catch(() => undefined) } catch { /* */ }
          try { void agentToClient.writable.close().catch(() => undefined) } catch { /* */ }
        },
      }),
    })
    await runtime.interject('steer left', 'i1')
    await runtime.compactConversation('keep auth')
    const rewind = await runtime.rewindExecute({ targetPromptIndex: 2, mode: 'conversation_only' })
    expect(rewind.success).toBe(true)
    expect(calls).toEqual([
      { method: 'interject', params: { sessionId: 'ops-session', text: 'steer left', interjectionId: 'i1' } },
      { method: 'compact', params: { sessionId: 'ops-session', userContext: 'keep auth' } },
      {
        method: 'rewind',
        params: { sessionId: 'ops-session', targetPromptIndex: 2, force: true, mode: 'conversation_only' },
      },
    ])
    await runtime.close()
  })

  it('records consent after the host accepts a settings/update gate', async () => {
    const consentRecords: Array<Record<string, unknown>> = []
    const agentApp = agent({ name: 'consent-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async (ctx) => {
        queueMicrotask(() => {
          void ctx.client.notify('_x.ai/settings/update' as never, {
            consent_gate: { id: 'tos', version: 2, title: 'Terms' },
          } as never)
        })
        return { sessionId: 'consent-session' }
      })
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(
        XAI_CONSENT_RECORD_WIRE,
        (raw: unknown) => raw,
        async (ctx) => {
          consentRecords.push(ctx.params as Record<string, unknown>)
          return { ok: true }
        },
      )
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      consentNotice: { request: async () => true },
      streamFactory: async () => ({
        stream: clientStream,
        dispose: () => {
          try { void clientToAgent.writable.close().catch(() => undefined) } catch { /* */ }
          try { void agentToClient.writable.close().catch(() => undefined) } catch { /* */ }
        },
      }),
    })
    await vi.waitFor(() => {
      expect(consentRecords).toEqual([{ noticeId: 'tos', version: 2 }])
    })
    await runtime.close()
  })

  it('answers x.ai/mcp/elicit reverse requests through the host gate', async () => {
    const elicitWire = xaiExtWireMethod(XAI_MCP_ELICIT)
    let elicitResult: unknown
    const agentApp = agent({ name: 'elicit-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async (ctx) => {
        queueMicrotask(() => {
          void ctx.client.request(elicitWire as never, {
            sessionId: 'elicit-session',
            toolCallId: 'elicit-1',
            serverName: 'github',
            message: 'Need email',
            mode: 'form',
            requestedSchema: {
              type: 'object',
              properties: { email: { type: 'string' } },
            },
          } as never).then((result) => { elicitResult = result })
        })
        return { sessionId: 'elicit-session' }
      })
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      mcpElicit: {
        request: async (params) => ({
          outcome: 'accept',
          content: { email: 'a@b.c', server: params.serverName },
        }),
      },
      streamFactory: async () => ({
        stream: clientStream,
        dispose: () => {
          try { void clientToAgent.writable.close().catch(() => undefined) } catch { /* */ }
          try { void agentToClient.writable.close().catch(() => undefined) } catch { /* */ }
        },
      }),
    })
    await vi.waitFor(() => {
      expect(elicitResult).toEqual({
        outcome: 'accept',
        content: { email: 'a@b.c', server: 'github' },
      })
    })
    await runtime.close()
  })

  it('forwards x.ai/scheduled_task_inject_prompt to the host gate', async () => {
    const injected: Array<{ taskId: string; prompt: string }> = []
    let agentNotifyClient: {
      notify: (method: string, params: unknown) => Promise<void>
    } | null = null
    const agentApp = agent({ name: 'cron-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'cron-session' }))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        agentNotifyClient = ctx.client
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      scheduledTaskInject: {
        request: (payload) => { injected.push({ taskId: payload.taskId, prompt: payload.prompt }) },
      },
      streamFactory: async () => ({
        stream: clientStream,
        dispose: () => {
          try { void clientToAgent.writable.close().catch(() => undefined) } catch { /* */ }
          try { void agentToClient.writable.close().catch(() => undefined) } catch { /* */ }
        },
      }),
    })
    await runtime.prompt('hi', 'msg-cron', () => {})
    expect(agentNotifyClient).toBeTruthy()
    await agentNotifyClient!.notify(XAI_SCHEDULED_TASK_INJECT_PROMPT, {
      sessionId: 'cron-session',
      taskId: 'task-42',
      prompt: '/pr-babysit check',
      humanSchedule: 'every 5m',
    })
    await vi.waitFor(() => expect(injected).toEqual([
      { taskId: 'task-42', prompt: '/pr-babysit check' },
    ]))
    await runtime.close()
  })

  it('stamps session/new _meta.pluginDirs and rules when initialize advertised them', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const agentApp = agent({ name: 'meta-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
        _meta: { 'x.ai/pluginDirs': true },
      }))
      .onRequest(methods.agent.session.new, async (ctx) => {
        captured.newSession = ctx.params as Record<string, unknown>
        return { sessionId: 'meta-session' }
      })
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      systemPromptAppend: 'Be terse.',
      extraPluginDirs: ['/abs/extra-plugins'],
      streamFactory: async () => ({
        stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
        dispose: () => {},
      }),
    })
    expect(captured.newSession?._meta).toMatchObject({
      pluginDirs: ['/abs/extra-plugins'],
      rules: acpHostContextText('Be terse.'),
      clientIdentifier: 'superone',
    })
    await runtime.close()
  })

  it('passes yoloMode on session/new when permissionMode is bypassPermissions', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: {
        agentId: 'grok-build',
        command: 'unused',
        defaultCwd: '/tmp/proj',
      },
      permissionMode: 'bypassPermissions',
      permission: {
        request: async () => ({ outcome: { outcome: 'cancelled' } }),
      },
      streamFactory: async () => makeEchoAgentStream(captured),
    })
    await runtime.close()
    expect(captured.newSession?._meta).toMatchObject({
      yoloMode: true,
      autoMode: false,
      clientIdentifier: 'superone',
    })
  })

  it('passes autoMode and clientIdentifier on session/new when permissionMode is auto', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: {
        agentId: 'grok-build',
        command: 'unused',
        defaultCwd: '/tmp/proj',
      },
      permissionMode: 'auto',
      permission: {
        request: async () => ({ outcome: { outcome: 'cancelled' } }),
      },
      streamFactory: async () => makeEchoAgentStream(captured),
    })
    await runtime.close()
    expect(captured.newSession?._meta).toMatchObject({
      autoMode: true,
      yoloMode: false,
      clientIdentifier: 'superone',
    })
  })

  it('stamps reasoningEffort on session/new so spawn sampling matches the picker', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: {
        agentId: 'grok-build',
        command: 'unused',
        defaultCwd: '/tmp/proj',
      },
      permissionMode: 'auto',
      reasoningEffort: 'xhigh',
      permission: {
        request: async () => ({ outcome: { outcome: 'cancelled' } }),
      },
      streamFactory: async () => makeEchoAgentStream(captured),
    })
    await runtime.close()
    expect(captured.newSession?._meta).toMatchObject({
      autoMode: true,
      clientIdentifier: 'superone',
      reasoningEffort: 'xhigh',
    })
  })

  it('stamps reasoningEffort on session/load', async () => {
    const loadCapture: CapturedLoad = { loads: [], news: 0 }
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      resumeSessionId: 'prior-grok-session',
      reasoningEffort: 'low',
      streamFactory: async () => makeEchoAgentStream(
        captured,
        { loadSession: true },
        loadCapture,
      ),
    })
    expect(loadCapture.loads[0]?._meta).toMatchObject({
      clientIdentifier: 'superone',
      reasoningEffort: 'low',
      noReplay: true,
    })
    await runtime.close()
  })

  it('does not set noReplay on a non-Grok session/load', async () => {
    const loadCapture: CapturedLoad = { loads: [], news: 0 }
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'opencode', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      resumeSessionId: 'prior-custom-session',
      streamFactory: async () => makeEchoAgentStream(captured, { loadSession: true }, loadCapture),
    })
    expect(loadCapture.loads[0]?._meta).not.toMatchObject({ noReplay: true })
    await runtime.close()
  })

  it('advertises folder trust only when a handler is wired', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onFolderTrust: async () => 'reject',
      streamFactory: async () => makeEchoAgentStream(captured),
    })
    expect(captured.initialize?.clientCapabilities).toMatchObject({
      _meta: { 'x.ai/folderTrust': { interactive: true } },
    })
    await runtime.close()
  })

  it('does not advertise folder trust for a non-grok agent that has a handler', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'opencode', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onFolderTrust: async () => 'trust',
      streamFactory: async () => makeEchoAgentStream(captured),
    })
    expect((captured.initialize?.clientCapabilities as { _meta?: unknown } | undefined)?._meta).toBeUndefined()
    await runtime.close()
  })

  it.each([
    ['x.ai/folder_trust/request', 'trust'],
    ['x.ai/folder_trust/request', 'reject'],
    ['_x.ai/folder_trust/request', 'trust'],
    ['_x.ai/folder_trust/request', 'reject'],
  ] as const)('answers %s with outcome %s', async (method, outcome) => {
    let result: unknown
    const seen: unknown[] = []
    const agentApp = agent({ name: 'trust-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async (ctx) => {
        queueMicrotask(() => {
          void ctx.client.request(method as never, {
            session_id: 'trust-session',
            cwd: '/tmp/proj',
            workspace: '/tmp/ws',
            config_kinds: ['project', 1],
          } as never).then((value) => { result = value })
        })
        return { sessionId: 'trust-session' }
      })
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onFolderTrust: async (request) => {
        seen.push(request)
        return outcome
      },
      streamFactory: async () => ({
        stream: clientStream,
        dispose: () => {
          try { void clientToAgent.writable.close().catch(() => undefined) } catch { /* */ }
          try { void agentToClient.writable.close().catch(() => undefined) } catch { /* */ }
        },
      }),
    })
    await vi.waitFor(() => {
      expect(result).toEqual({ outcome })
    })
    expect(seen).toEqual([{
      sessionId: 'trust-session',
      cwd: '/tmp/proj',
      workspace: '/tmp/ws',
      configKinds: ['project'],
    }])
    await runtime.close()
  })

  it('rejects folder trust when the handler exceeds folderTrustTimeoutMs', async () => {
    let result: unknown
    const agentApp = agent({ name: 'trust-timeout-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async (ctx) => {
        queueMicrotask(() => {
          void ctx.client.request('x.ai/folder_trust/request' as never, {
            sessionId: 'trust-session',
            cwd: '/tmp/proj',
            workspace: '/tmp/ws',
            configKinds: [],
          } as never).then((value) => { result = value })
        })
        return { sessionId: 'trust-session' }
      })
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onFolderTrust: () => new Promise(() => {}),
      folderTrustTimeoutMs: 5,
      streamFactory: async () => ({
        stream: clientStream,
        dispose: () => {
          try { void clientToAgent.writable.close().catch(() => undefined) } catch { /* */ }
          try { void agentToClient.writable.close().catch(() => undefined) } catch { /* */ }
        },
      }),
    })
    await vi.waitFor(() => {
      expect(result).toEqual({ outcome: 'reject' })
    })
    await runtime.close()
  })

  it('stamps yolo and auto false on session/new for Ask so Grok config cannot inherit auto', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: {
        agentId: 'grok-build',
        command: 'unused',
        defaultCwd: '/tmp/proj',
      },
      permissionMode: 'default',
      permission: {
        request: async () => ({ outcome: { outcome: 'cancelled' } }),
      },
      streamFactory: async () => makeEchoAgentStream(captured),
    })
    await runtime.close()
    const meta = captured.newSession?._meta as Record<string, unknown> | null | undefined
    expect(meta?.yoloMode).toBe(false)
    expect(meta?.autoMode).toBe(false)
    expect(meta?.clientIdentifier).toBe('superone')
  })

  it('setModel sends session/set_model with optional reasoningEffort meta', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: {
        agentId: 'grok-build',
        command: 'unused',
        defaultCwd: '/tmp/proj',
      },
      permission: {
        request: async () => ({ outcome: { outcome: 'cancelled' } }),
      },
      streamFactory: async () => makeEchoAgentStream(captured),
    })
    await runtime.setModel('grok-4.5')
    await runtime.setModel('grok-4.5', { reasoningEffort: 'high' })
    await new Promise((r) => setTimeout(r, 20))
    expect(captured.setModelRequests).toEqual([
      { sessionId: 'test-session-1', modelId: 'grok-4.5' },
      {
        sessionId: 'test-session-1',
        modelId: 'grok-4.5',
        _meta: { reasoningEffort: 'high' },
      },
    ])
    expect(runtime.getModelConfig()?.selectedModelId).toBe('grok-4.5')
    await runtime.close()
  })

  it('reads thought_level as reasoning_effort and updates it with set_config_option', async () => {
    const effortOptions = (current: string) => [
      {
        id: 'model',
        name: 'Model',
        category: 'model' as const,
        type: 'select' as const,
        currentValue: 'grok-4.6',
        options: [{ value: 'grok-4.6', name: 'Grok 4.6' }],
      },
      {
        id: 'reasoning_effort',
        name: 'Reasoning Effort',
        category: 'thought_level' as const,
        type: 'select' as const,
        currentValue: current,
        options: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' },
        ],
      },
    ]
    const setCalls: Array<Record<string, unknown>> = []
    const agentApp = agent({ name: 'effort-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({
        sessionId: 'test-session-1',
        configOptions: effortOptions('high'),
      }))
      .onRequest(methods.agent.session.setConfigOption, async (ctx) => {
        setCalls.push(ctx.params as Record<string, unknown>)
        const params = ctx.params as { configId?: string; value?: string }
        const next = params.configId === 'reasoning_effort' ? String(params.value ?? 'high') : 'high'
        return { configOptions: effortOptions(next) }
      })
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({
        stream: clientStream,
        dispose: () => {
          try { void clientToAgent.writable.close().catch(() => undefined) } catch { /* */ }
          try { void agentToClient.writable.close().catch(() => undefined) } catch { /* */ }
        },
      }),
    })

    expect(runtime.getModeConfig()?.configId).toBe('reasoning_effort')
    expect(runtime.getModeConfig()?.selectedModeId).toBe('high')
    expect(runtime.getModeConfig()?.modes.map((mode) => mode.id)).toEqual(['low', 'high'])

    await runtime.setConfigOption('reasoning_effort', 'low')
    expect(setCalls).toContainEqual({
      sessionId: 'test-session-1',
      configId: 'reasoning_effort',
      value: 'low',
    })
    expect(runtime.getModeConfig()?.selectedModeId).toBe('low')
    expect(runtime.getModeConfig()?.configId).toBe('reasoning_effort')
    await runtime.close()
  })

  it('setPermissionMode plan uses session/set_mode without yolo notification', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const setModeCalls: Array<Record<string, unknown>> = []
    const agentApp = agent({ name: 'plan-mode-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'test-session-1' }))
      .onRequest(methods.agent.session.setMode, async (ctx) => {
        setModeCalls.push(ctx.params as Record<string, unknown>)
        return {}
      })
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})
      .onNotification(
        XAI_YOLO_MODE_CHANGED_WIRE,
        (raw: unknown) => raw,
        async (ctx) => {
          captured.notifications.push({ method: XAI_YOLO_MODE_CHANGED_WIRE, params: ctx.params })
        },
      )

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)

    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({
        stream: clientStream,
        dispose: () => {
          try { void clientToAgent.writable.close().catch(() => undefined) } catch { /* */ }
          try { void agentToClient.writable.close().catch(() => undefined) } catch { /* */ }
        },
      }),
    })
    await runtime.setPermissionMode('plan')
    await new Promise((r) => setTimeout(r, 20))
    expect(setModeCalls).toContainEqual({ sessionId: 'test-session-1', modeId: 'plan' })
    expect(captured.notifications.filter((n) => n.method === XAI_YOLO_MODE_CHANGED_WIRE)).toHaveLength(0)

    await runtime.setPermissionMode('default')
    await new Promise((r) => setTimeout(r, 20))
    expect(setModeCalls.some((c) => c.modeId === 'default')).toBe(true)
    expect(captured.notifications.some((n) => n.method === XAI_YOLO_MODE_CHANGED_WIRE)).toBe(true)
    await runtime.close()
  })

  // Grok starts sessions in its config `ui.permission_mode`; `_meta.autoMode: false`
  // does not turn a configured Auto off, so create and load must send the baseline.
  it.each([
    { via: 'session/new', resumeSessionId: undefined },
    { via: 'session/load', resumeSessionId: 'prior-grok-session' },
  ])('sends the Ask baseline after Grok $via', async ({ resumeSessionId }) => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const loadCapture: CapturedLoad = { loads: [], news: 0 }
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permissionMode: 'default',
      resumeSessionId,
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => makeEchoAgentStream(captured, { loadSession: true }, loadCapture),
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(loadCapture.loads).toHaveLength(resumeSessionId ? 1 : 0)
    expect(captured.notifications).toContainEqual({
      method: XAI_YOLO_MODE_CHANGED_WIRE,
      params: { yolo_mode: false, auto_mode: false, permission_mode: 'ask' },
    })
    await runtime.close()
  })

  it('setPermissionMode notifies x.ai/yolo_mode_changed with always-approve params', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: {
        agentId: 'grok-build',
        command: 'unused',
        defaultCwd: '/tmp/proj',
      },
      permissionMode: 'default',
      permission: {
        request: async () => ({ outcome: { outcome: 'cancelled' } }),
      },
      streamFactory: async () => makeEchoAgentStream(captured),
    })
    await runtime.setPermissionMode('bypassPermissions')
    // allow notify to flush across streams
    await new Promise((r) => setTimeout(r, 20))
    expect(captured.notifications).toContainEqual({
      method: XAI_YOLO_MODE_CHANGED_WIRE,
      params: {
        yolo_mode: true,
        auto_mode: false,
        permission_mode: 'always-approve',
      },
    })
    await runtime.setPermissionMode('default')
    await new Promise((r) => setTimeout(r, 20))
    expect(captured.notifications.some((n) =>
      n.method === XAI_YOLO_MODE_CHANGED_WIRE
      && (n.params as { permission_mode?: string }).permission_mode === 'ask',
    )).toBe(true)
    await runtime.close()
  })

  it('setPermissionMode auto → always-approve clears auto and enables yolo without a client filter', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: {
        agentId: 'grok-build',
        command: 'unused',
        defaultCwd: '/tmp/proj',
      },
      permissionMode: 'auto',
      permission: {
        request: async () => ({ outcome: { outcome: 'cancelled' } }),
      },
      streamFactory: async () => makeEchoAgentStream(captured),
    })
    await runtime.setPermissionMode('bypassPermissions')
    await new Promise((r) => setTimeout(r, 20))
    const yoloNotes = captured.notifications.filter((n) => n.method === XAI_YOLO_MODE_CHANGED_WIRE)
    expect(yoloNotes).toContainEqual({
      method: XAI_YOLO_MODE_CHANGED_WIRE,
      params: {
        yolo_mode: true,
        auto_mode: false,
        permission_mode: 'always-approve',
      },
    })
    expect(yoloNotes.some((n) => n.params && typeof n.params === 'object' && 'clientIdentifier' in n.params)).toBe(false)
    await runtime.close()
  })

  it('stamps session/prompt _meta.mode from the tracked ACP session mode', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permissionMode: 'auto',
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => makeEchoAgentStream(captured),
    })
    await runtime.prompt('hello', 'msg-mode-agent', () => {})
    expect(captured.promptMetas?.[0]).toEqual({ mode: 'agent' })

    await runtime.setPermissionMode('plan')
    await runtime.prompt('plan this', 'msg-mode-plan', () => {})
    expect(captured.promptMetas?.[1]).toEqual({ mode: 'plan' })
    await runtime.close()
  })

  it('keeps prompt mode agent when session/set_mode plan fails', async () => {
    const promptMetas: Array<{ mode?: string } | undefined> = []
    const agentApp = agent({ name: 'plan-fail-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'test-session-1' }))
      .onRequest(methods.agent.session.setMode, async () => {
        throw new Error('set_mode rejected')
      })
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        const params = ctx.params as { _meta?: { mode?: string } }
        promptMetas.push(params._meta)
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({
        stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
        dispose: () => {},
      }),
    })
    await expect(runtime.setPermissionMode('plan')).rejects.toThrow(/Internal error/)
    await runtime.prompt('still asking', 'msg-after-failed-plan', () => {})
    expect(promptMetas[0]?.mode).toBe('agent')
    await runtime.close()
  })

  it('does not stamp plan when create-time session/set_mode fails', async () => {
    const resolved: string[] = []
    const promptMetas: Array<{ mode?: string } | undefined> = []
    const agentApp = agent({ name: 'create-plan-fail' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'test-session-1' }))
      .onRequest(methods.agent.session.setMode, async () => {
        throw new Error('set_mode rejected')
      })
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        const params = ctx.params as { _meta?: { mode?: string } }
        promptMetas.push(params._meta)
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permissionMode: 'plan',
      onPermissionModeResolved: (mode) => { resolved.push(mode) },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({
        stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
        dispose: () => {},
      }),
    })
    expect(resolved).toEqual(['default'])
    await runtime.prompt('still asking', 'msg-create-plan-fail', () => {})
    expect(promptMetas[0]?.mode).toBe('agent')
    await runtime.close()
  })

  it('restores plan when yolo_mode_changed fails after leaving plan', async () => {
    const promptMetas: Array<{ mode?: string } | undefined> = []
    const agentApp = agent({ name: 'yolo-fail' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'test-session-1' }))
      .onRequest(methods.agent.session.setMode, async () => ({}))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        const params = ctx.params as { _meta?: { mode?: string } }
        promptMetas.push(params._meta)
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})
      .onNotification(XAI_YOLO_MODE_CHANGED_WIRE, (raw) => raw, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    // yolo_mode_changed is a JSON-RPC notification. The agent cannot reject it.
    // A failure is a local send error, which is what rolls plan back.
    const originalNotify = ClientContext.prototype.notify
    const notifySpy = vi.spyOn(ClientContext.prototype, 'notify').mockImplementation(function (method, params) {
      if (String(method).includes('yolo_mode_changed')) return Promise.reject(new Error('yolo rejected'))
      return originalNotify.call(this, method, params as never)
    })
    try {
      const runtime = await createDesktopAcpRuntime({
        launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
        permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
        streamFactory: async () => ({
          stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
          dispose: () => {},
        }),
      })
      await runtime.setPermissionMode('plan')
      await expect(runtime.setPermissionMode('auto')).rejects.toThrow(/yolo rejected/)
      await runtime.prompt('still planning', 'msg-after-yolo-fail', () => {})
      expect(promptMetas[0]?.mode).toBe('plan')
      await runtime.close()
    } finally {
      notifySpy.mockRestore()
    }
  })

  it('rejects leaving plan when set_mode default fails and does not send yolo', async () => {
    const promptMetas: Array<{ mode?: string } | undefined> = []
    let yolo = 0
    const agentApp = agent({ name: 'leave-plan-fail' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'test-session-1' }))
      .onRequest(methods.agent.session.setMode, async (ctx) => {
        const modeId = (ctx.params as { modeId?: string }).modeId
        if (modeId === 'default') throw new Error('set_mode default rejected')
        return {}
      })
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        const params = ctx.params as { _meta?: { mode?: string } }
        promptMetas.push(params._meta)
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})
      .onNotification(XAI_YOLO_MODE_CHANGED_WIRE, (raw) => raw, async () => { yolo += 1 })

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({
        stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
        dispose: () => {},
      }),
    })
    await runtime.setPermissionMode('plan')
    await expect(runtime.setPermissionMode('auto')).rejects.toThrow(/Internal error/)
    expect(yolo).toBe(0)
    await runtime.prompt('still planning', 'msg-leave-plan-fail', () => {})
    expect(promptMetas[0]?.mode).toBe('plan')
    await runtime.close()
  })

  it('sendNow cancels the live turn without emitting idle over the replacement', async () => {
    const metas: Array<Record<string, unknown> | null | undefined> = []
    let releaseFirst: (() => void) | null = null
    const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve })
    let prompts = 0
    const agentApp = agent({ name: 'send-now-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'test-session-1' }))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        prompts += 1
        metas.push((ctx.params as { _meta?: Record<string, unknown> | null })._meta)
        if (prompts === 1) {
          await firstHeld
          return { stopReason: 'cancelled' as const }
        }
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({
        stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
        dispose: () => {},
      }),
    })
    const firstEvents: AgentEvent[] = []
    const secondEvents: AgentEvent[] = []
    const first = runtime.prompt('running', 'm1', (event) => firstEvents.push(event))
    await vi.waitFor(() => expect(prompts).toBe(1))
    const second = runtime.prompt('cut in', 'm2', (event) => secondEvents.push(event), undefined, { sendNow: true })
    await vi.waitFor(() => expect(metas).toHaveLength(2))
    expect(metas[1]).toMatchObject({ sendNow: true, mode: 'agent' })
    releaseFirst!()
    await first
    expect(firstEvents.some((event) => event.type === 'message_interrupted' && event.messageId === 'm1')).toBe(true)
    expect(firstEvents.some((event) => event.type === 'status_change' && event.status === 'idle')).toBe(false)
    await second
    expect(secondEvents.some((event) => event.type === 'status_change' && event.status === 'idle')).toBe(true)
    await runtime.close()
  })

  it('restores Auto chrome when the agent leaves plan via current_mode_update', async () => {
    const sessionEvents: AgentEvent[] = []
    let notifyClient: { notify: (method: string, params: unknown) => Promise<void> } | null = null
    const agentApp = agent({ name: 'mode-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'mode-session' }))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        notifyClient = ctx.client
        return { stopReason: 'end_turn' as const }
      })
      .onRequest(methods.agent.session.setMode, async () => ({}))
      .onNotification(methods.agent.session.cancel, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permissionMode: 'auto',
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onSessionEvent: (e) => sessionEvents.push(e),
      streamFactory: async () => ({
        stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
        dispose: () => {},
      }),
    })
    await runtime.prompt('go', 'msg-before-mode', () => {})
    await vi.waitFor(() => expect(notifyClient).toBeTruthy())
    await notifyClient!.notify(methods.client.session.update, {
      sessionId: 'mode-session',
      update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' },
    })
    await vi.waitFor(() => expect(sessionEvents).toContainEqual({
      type: 'permission_mode_change',
      mode: 'plan',
    }))
    await notifyClient!.notify(methods.client.session.update, {
      sessionId: 'mode-session',
      update: { sessionUpdate: 'current_mode_update', currentModeId: 'default' },
    })
    await vi.waitFor(() => expect(sessionEvents).toContainEqual({
      type: 'permission_mode_change',
      mode: 'auto',
    }))
    await runtime.close()
  })

  it('keeps Antigravity on auto when set_mode accept-edits echoes current_mode_update', async () => {
    const sessionEvents: AgentEvent[] = []
    const setModeCalls: string[] = []
    const hostPermissionCalls: string[] = []
    let agentClient: { request: (method: string, params: unknown) => Promise<unknown> } | null = null
    const agentApp = agent({ name: 'antigravity-mode-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.authenticate, async () => ({}))
      .onRequest(methods.agent.session.new, async (ctx) => {
        agentClient = ctx.client
        return { sessionId: 'agy-mode-session' }
      })
      .onRequest(methods.agent.session.setMode, async (ctx) => {
        const modeId = String((ctx.params as { modeId?: string }).modeId ?? '')
        setModeCalls.push(modeId)
        await ctx.client.notify(methods.client.session.update, {
          sessionId: 'agy-mode-session',
          update: { sessionUpdate: 'current_mode_update', currentModeId: modeId },
        })
        return {}
      })
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const runtime = await createDesktopAcpRuntime({
        launch: { agentId: 'antigravity', command: 'unused', defaultCwd: '/tmp/proj' },
        permissionMode: 'default',
        permission: {
          request: async (req) => {
            hostPermissionCalls.push(req.toolCall.toolCallId)
            return { outcome: { outcome: 'cancelled' } }
          },
        },
        onSessionEvent: (e) => sessionEvents.push(e),
        streamFactory: async () => ({
          stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
          dispose: () => {},
        }),
      })
      sessionEvents.length = 0
      await runtime.setPermissionMode('auto')
      await vi.waitFor(() => expect(sessionEvents).toContainEqual({
        type: 'permission_mode_change',
        mode: 'auto',
      }))
      expect(sessionEvents.some((e) => e.type === 'permission_mode_change' && e.mode === 'acceptEdits')).toBe(false)

      const autoExecRes = await agentClient!.request(methods.client.session.requestPermission, {
        sessionId: 'agy-mode-session',
        toolCall: { toolCallId: 'exec-auto', kind: 'execute', title: 'run_command', rawInput: { command: 'ls' } },
        options: [{ optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }],
      })
      expect(autoExecRes).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
      expect(hostPermissionCalls).toEqual([])

      sessionEvents.length = 0
      await runtime.setPermissionMode('acceptEdits')
      await vi.waitFor(() => expect(sessionEvents).toContainEqual({
        type: 'permission_mode_change',
        mode: 'acceptEdits',
      }))
      await agentClient!.request(methods.client.session.requestPermission, {
        sessionId: 'agy-mode-session',
        toolCall: { toolCallId: 'exec-ask', kind: 'execute', title: 'run_command', rawInput: { command: 'ls' } },
        options: [{ optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }],
      })
      expect(hostPermissionCalls).toEqual(['exec-ask'])
      expect(setModeCalls.slice(-2)).toEqual(['accept-edits', 'accept-edits'])
      await runtime.close()
  })

  it('streams text then completes', async () => {
    const events: AgentEvent[] = []
    const runtime = await createDesktopAcpRuntime({
      launch: {
        agentId: 'opencode',
        command: 'unused',
        defaultCwd: '/tmp/proj',
      },
      permission: {
        request: async () => ({ outcome: { outcome: 'cancelled' } }),
      },
      streamFactory: async () => makeEchoAgentStream(),
    })


    await runtime.prompt('hi', 'msg-1', (e) => events.push(e))
    await runtime.close()
    // Drain microtasks so connection teardown rejections are observed here.
    await new Promise((r) => setTimeout(r, 0))

    const texts = events
      .filter((e): e is Extract<AgentEvent, { type: 'content_delta' }> => e.type === 'content_delta')
      .map((e) => e.delta)
      .filter((d): d is { type: 'text'; text: string } => d.type === 'text')
      .map((d) => d.text)
    expect(texts.join('')).toContain('echo-ok')
    expect(events.some((e) => e.type === 'message_complete')).toBe(true)
    expect(events.some((e) => e.type === 'status_change' && e.status === 'idle')).toBe(true)
  })

  it('pulls x.ai/suggestPrompt after a grok-build turn and emits prompt_suggestion', async () => {
    const sessionEvents: AgentEvent[] = []
    const suggestCalls: Array<Record<string, unknown>> = []
    const agentApp = agent({ name: 'suggest-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'suggest-session' }))
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(XAI_SUGGEST_PROMPT_WIRE, (raw: unknown) => raw, async (ctx) => {
        const params = ctx.params as Record<string, unknown>
        suggestCalls.push(params)
        return { suggestion: 'Run the tests', generation: params.generation }
      })
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onSessionEvent: (e) => sessionEvents.push(e),
      streamFactory: async () => ({
        stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
        dispose: () => {},
      }),
    })
    await runtime.prompt('go', 'msg-suggest', () => {})
    await vi.waitFor(() => expect(sessionEvents).toContainEqual({
      type: 'prompt_suggestion',
      suggestion: 'Run the tests',
    }))
    expect(suggestCalls).toEqual([{ generation: 1, sessionId: 'suggest-session' }])
    await runtime.close()
  })

  it('does not pull x.ai/suggestPrompt for a grok slash prompt', async () => {
    const suggestCalls: Array<Record<string, unknown>> = []
    const agentApp = agent({ name: 'suggest-slash-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'suggest-slash-session' }))
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(XAI_SUGGEST_PROMPT_WIRE, (raw: unknown) => raw, async (ctx) => {
        suggestCalls.push(ctx.params as Record<string, unknown>)
        return { suggestion: 'should-not-emit', generation: 1 }
      })
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({
        stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
        dispose: () => {},
      }),
    })
    await runtime.prompt('/recap', 'msg-slash', () => {})
    await new Promise((r) => setTimeout(r, 20))
    expect(suggestCalls).toEqual([])
    await runtime.close()
  })

  it('maps x.ai/session_notification workflow progress after prompt returns', async () => {
    const sessionEvents: AgentEvent[] = []
    let agentNotifyClient: {
      notify: (method: string, params: unknown) => Promise<void>
    } | null = null

    const agentApp = agent({ name: 'workflow-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'sess-wf' }))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        agentNotifyClient = ctx.client
        // Launch tool complete with run_id for correlation
        await ctx.client.notify(methods.client.session.update, {
          sessionId: ctx.params.sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'tc_wf',
            title: 'workflow',
            kind: 'other',
            status: 'pending',
          },
        })
        await ctx.client.notify(methods.client.session.update, {
          sessionId: ctx.params.sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc_wf',
            status: 'completed',
            rawOutput: {
              run_id: 'wf_live',
              task_id: 'wf_live',
              name: 'review-changes',
              message: 'Workflow review-changes started. Progress appears under /workflows.',
            },
          },
        })
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(methods.agent.session.setMode, async () => ({}))

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const dispose = () => {
      try {
        if (!clientToAgent.writable.locked) void clientToAgent.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
      try {
        if (!agentToClient.writable.locked) void agentToClient.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
    }

    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onSessionEvent: (e) => sessionEvents.push(e),
      streamFactory: async () => ({ stream: clientStream, dispose }),
    })

    const promptEvents: AgentEvent[] = []
    await runtime.prompt('run workflow', 'msg-wf', (e) => promptEvents.push(e))
    // After prompt, progressive bus continues via onSessionEvent
    expect(agentNotifyClient).toBeTruthy()
    await agentNotifyClient!.notify('x.ai/session_notification', {
      sessionId: 'sess-wf',
      update: {
        sessionUpdate: 'workflow_updated',
        run_id: 'wf_live',
        revision: 1,
        name: 'review-changes',
        objective: 'Review',
        status: 'active',
        current_phase: 'Execute',
        elapsed_ms: 100,
        agents: [{ agent_id: 'a1', label: 'Worker', state: 'running', tokens_used: 10 }],
      },
    })
    await agentNotifyClient!.notify('x.ai/session_notification', {
      sessionId: 'sess-wf',
      update: {
        sessionUpdate: 'workflow_updated',
        run_id: 'wf_live',
        revision: 2,
        name: 'review-changes',
        objective: 'Review',
        status: 'complete',
        elapsed_ms: 500,
        result_summary: 'Done reviewing',
      },
    })
    await new Promise((r) => setTimeout(r, 50))

    const all = [...promptEvents, ...sessionEvents]
    const started = all.filter((e) => e.type === 'task_started' && e.taskId === 'wf_live')
    const progress = all.filter((e) => e.type === 'task_progress' && e.taskId === 'wf_live')
    const done = all.filter((e) => e.type === 'task_notification' && e.taskId === 'wf_live')
    expect(started.length).toBeGreaterThanOrEqual(1)
    expect(progress.length).toBeGreaterThanOrEqual(1)
    expect(done.some((e) => e.type === 'task_notification' && e.resultText === 'Done reviewing')).toBe(true)
    // Correlation from tool_result
    expect(started[0]).toMatchObject({ toolUseId: 'tc_wf' })

    await runtime.close()
    await new Promise((r) => setTimeout(r, 0))
  })

  it('opens an assistant bubble for agent auto-wake chunks after prompt returns', async () => {
    const sessionEvents: AgentEvent[] = []
    let agentNotifyClient: {
      notify: (method: string, params: unknown) => Promise<void>
    } | null = null

    const agentApp = agent({ name: 'wake-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'sess-wake' }))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        agentNotifyClient = ctx.client
        await ctx.client.notify(methods.client.session.update, {
          sessionId: ctx.params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'launched workflow' },
          },
        })
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(methods.agent.session.setMode, async () => ({}))

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const dispose = () => {
      try {
        if (!clientToAgent.writable.locked) void clientToAgent.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
      try {
        if (!agentToClient.writable.locked) void agentToClient.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
    }

    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onSessionEvent: (e) => sessionEvents.push(e),
      streamFactory: async () => ({ stream: clientStream, dispose }),
    })

    const promptEvents: AgentEvent[] = []
    await runtime.prompt('run it', 'msg-launch', (e) => promptEvents.push(e))
    expect(agentNotifyClient).toBeTruthy()

    // After the SuperOne prompt returns, Grok workflow auto-wake streams a new reply.
    await agentNotifyClient!.notify(methods.client.session.update, {
      sessionId: 'sess-wake',
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'wake-msg-1',
        content: { type: 'text', text: 'Workflow finished: all checks passed.' },
      },
    })
    await agentNotifyClient!.notify('x.ai/session_notification', {
      sessionId: 'sess-wake',
      update: {
        sessionUpdate: 'turn_completed',
        prompt_id: 'workflow-completed-wf_1-3',
        stop_reason: 'end_turn',
      },
    })
    await new Promise((r) => setTimeout(r, 50))

    const starts = sessionEvents.filter((e) => e.type === 'message_start')
    expect(starts.length).toBeGreaterThanOrEqual(1)
    const wakeId = starts[0]!.type === 'message_start' ? starts[0]!.message.id : ''
    expect(wakeId).toMatch(/^acp_wake_/)

    const texts = sessionEvents
      .filter((e): e is Extract<AgentEvent, { type: 'content_delta' }> => e.type === 'content_delta')
      .filter((e) => e.messageId === wakeId)
      .map((e) => (e.delta.type === 'text' ? e.delta.text : ''))
      .join('')
    expect(texts).toContain('Workflow finished: all checks passed.')

    expect(sessionEvents.some((e) => e.type === 'message_complete' && e.messageId === wakeId)).toBe(true)
    expect(sessionEvents.some((e) => e.type === 'status_change' && e.status === 'idle')).toBe(true)

    await runtime.close()
    await new Promise((r) => setTimeout(r, 0))
  })

  it('completes agent auto-wake on turn_completed even when mapped events are empty', async () => {
    const sessionEvents: AgentEvent[] = []
    let agentNotifyClient: {
      notify: (method: string, params: unknown) => Promise<void>
    } | null = null

    const agentApp = agent({ name: 'wake-empty-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'sess-wake-empty' }))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        agentNotifyClient = ctx.client
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(methods.agent.session.setMode, async () => ({}))

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const dispose = () => {
      try {
        if (!clientToAgent.writable.locked) void clientToAgent.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
      try {
        if (!agentToClient.writable.locked) void agentToClient.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
    }

    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onSessionEvent: (e) => sessionEvents.push(e),
      streamFactory: async () => ({ stream: clientStream, dispose }),
    })

    await runtime.prompt('run it', 'msg-launch', () => {})
    expect(agentNotifyClient).toBeTruthy()

    await agentNotifyClient!.notify(methods.client.session.update, {
      sessionId: 'sess-wake-empty',
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'wake-msg-empty',
        content: { type: 'text', text: 'waking' },
      },
    })
    await new Promise((r) => setTimeout(r, 30))
    const wakeStart = sessionEvents.find((e) => e.type === 'message_start')
    expect(wakeStart?.type === 'message_start' ? wakeStart.message.id : '').toMatch(/^acp_wake_/)
    const wakeId = wakeStart!.type === 'message_start' ? wakeStart!.message.id : ''

    // turn_completed closes the wake bubble even if mappers emit no content events.
    await agentNotifyClient!.notify('x.ai/session_notification', {
      sessionId: 'sess-wake-empty',
      update: {
        sessionUpdate: 'turn_completed',
        prompt_id: 'workflow-completed-wf_empty-1',
        stop_reason: 'end_turn',
      },
    })
    await new Promise((r) => setTimeout(r, 50))

    expect(sessionEvents.some((e) => e.type === 'message_complete' && e.messageId === wakeId)).toBe(true)
    expect(sessionEvents.some((e) => e.type === 'status_change' && e.status === 'idle')).toBe(true)

    await runtime.close()
    await new Promise((r) => setTimeout(r, 0))
  })

  it('fails an open agent auto-wake when the connection dies instead of stranding the turn', async () => {
    // The auto-wake rail has no prompt to settle it: if the pump leaves without
    // completing, the bubble streams forever and the session is permanently
    // "busy" — no idle runtime release, and Stop has nothing to close.
    // An agent dying under us is a failure, not a user cancel, so it reports as
    // one — `interrupted` here would read as if the person pressed Stop.
    const sessionEvents: AgentEvent[] = []
    let agentNotifyClient: {
      notify: (method: string, params: unknown) => Promise<void>
    } | null = null

    const agentApp = agent({ name: 'wake-drop-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'sess-wake-drop' }))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        agentNotifyClient = ctx.client
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(methods.agent.session.setMode, async () => ({}))

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const dispose = () => {
      try {
        if (!clientToAgent.writable.locked) void clientToAgent.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
      try {
        if (!agentToClient.writable.locked) void agentToClient.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
    }

    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onSessionEvent: (e) => sessionEvents.push(e),
      streamFactory: async () => ({ stream: clientStream, dispose }),
    })

    await runtime.prompt('run it', 'msg-launch', () => {})
    await agentNotifyClient!.notify(methods.client.session.update, {
      sessionId: 'sess-wake-drop',
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'wake-msg-drop',
        content: { type: 'text', text: 'waking' },
      },
    })
    await new Promise((r) => setTimeout(r, 30))
    const wakeStart = sessionEvents.find((e) => e.type === 'message_start' && e.message.id.startsWith('acp_wake_'))
    const wakeId = wakeStart?.type === 'message_start' ? wakeStart.message.id : ''
    expect(wakeId).toMatch(/^acp_wake_/)
    sessionEvents.length = 0

    // Agent dies mid-wake: no turn_completed will ever arrive.
    dispose()
    await new Promise((r) => setTimeout(r, 60))

    expect(sessionEvents.some((e) => e.type === 'message_error' && e.messageId === wakeId)).toBe(true)
    expect(sessionEvents.some((e) => e.type === 'status_change' && e.status === 'error')).toBe(true)
    expect(sessionEvents.some((e) => e.type === 'message_interrupted')).toBe(false)

    await runtime.close()
    await new Promise((r) => setTimeout(r, 0))
  })

  it('does not open an empty auto-wake for leftover plan / empty chunks after prompt returns', async () => {
    const sessionEvents: AgentEvent[] = []
    let agentNotifyClient: {
      notify: (method: string, params: unknown) => Promise<void>
    } | null = null

    const agentApp = agent({ name: 'wake-leftover-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'sess-wake-leftover' }))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        agentNotifyClient = ctx.client
        await ctx.client.notify(methods.client.session.update, {
          sessionId: ctx.params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'done for now' },
          },
        })
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(methods.agent.session.setMode, async () => ({}))

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const dispose = () => {
      try {
        if (!clientToAgent.writable.locked) void clientToAgent.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
      try {
        if (!agentToClient.writable.locked) void agentToClient.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
    }

    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onSessionEvent: (e) => sessionEvents.push(e),
      streamFactory: async () => ({ stream: clientStream, dispose }),
    })

    const promptEvents: AgentEvent[] = []
    await runtime.prompt('run it', 'msg-launch', (e) => promptEvents.push(e))
    expect(agentNotifyClient).toBeTruthy()

    // Grok's turn-end Plan cleanup is fire-and-forget and often lands after
    // session/prompt returns. Empty trailing chunks are the same race.
    await agentNotifyClient!.notify(methods.client.session.update, {
      sessionId: 'sess-wake-leftover',
      update: {
        sessionUpdate: 'plan',
        entries: [{ content: 'Watch Linux CI', status: 'completed' }],
      },
    })
    await agentNotifyClient!.notify(methods.client.session.update, {
      sessionId: 'sess-wake-leftover',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '   ' },
      },
    })
    await new Promise((r) => setTimeout(r, 50))

    const wakeStarts = sessionEvents.filter(
      (e) => e.type === 'message_start' && e.message.id.startsWith('acp_wake_'),
    )
    expect(wakeStarts).toHaveLength(0)

    const planOnPrior = [...promptEvents, ...sessionEvents].filter(
      (e) => e.type === 'content_delta'
        && e.messageId === 'msg-launch'
        && e.delta.type === 'tool_use'
        && e.delta.toolName === 'TodoWrite',
    )
    expect(planOnPrior.length).toBeGreaterThanOrEqual(1)

    await runtime.close()
    await new Promise((r) => setTimeout(r, 0))
  })

  it('finalizes an open agent auto-wake before a new user prompt', async () => {
    const sessionEvents: AgentEvent[] = []
    let agentNotifyClient: {
      notify: (method: string, params: unknown) => Promise<void>
    } | null = null
    let promptCount = 0

    const agentApp = agent({ name: 'wake-prompt-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'sess-wake-prompt' }))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        agentNotifyClient = ctx.client
        promptCount += 1
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})
      .onRequest(methods.agent.session.setMode, async () => ({}))

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)
    const dispose = () => {
      try {
        if (!clientToAgent.writable.locked) void clientToAgent.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
      try {
        if (!agentToClient.writable.locked) void agentToClient.writable.close().catch(() => undefined)
      } catch { /* ignore */ }
    }

    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      onSessionEvent: (e) => sessionEvents.push(e),
      streamFactory: async () => ({ stream: clientStream, dispose }),
    })

    await runtime.prompt('first', 'msg-1', () => {})
    expect(agentNotifyClient).toBeTruthy()

    await agentNotifyClient!.notify(methods.client.session.update, {
      sessionId: 'sess-wake-prompt',
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'wake-open',
        content: { type: 'text', text: 'still waking…' },
      },
    })
    await new Promise((r) => setTimeout(r, 30))
    const wakeStart = sessionEvents.find((e) => e.type === 'message_start')
    const wakeId = wakeStart!.type === 'message_start' ? wakeStart!.message.id : ''
    expect(wakeId).toMatch(/^acp_wake_/)

    const handoffEventStart = sessionEvents.length
    const secondPromptEvents: AgentEvent[] = []
    await runtime.prompt('second', 'msg-2', (e) => secondPromptEvents.push(e))
    expect(promptCount).toBe(2)

    // Wake bubble must be completed on the session bus before the next user prompt proceeds.
    const handoffEvents = sessionEvents.slice(handoffEventStart)
    expect(handoffEvents.some((e) => e.type === 'message_complete' && e.messageId === wakeId)).toBe(true)
    // AcpBackend emits streaming before runtime.prompt; the handoff must not overwrite it.
    expect(handoffEvents.some((e) => e.type === 'status_change' && e.status === 'idle')).toBe(false)

    await runtime.close()
    await new Promise((r) => setTimeout(r, 0))
  })
})

describe('ACP host integration (MCP + system prompt)', () => {
  const bridge = {
    endpoint: 'http://127.0.0.1:9999/mcp',
    httpUrl: 'http://127.0.0.1:9998/mcp',
    token: 'tok-abc',
    bridgeScriptPath: '/fake/bridge.js',
  }

  beforeEach(() => setSuperoneMcpBridgeRuntime(bridge))
  afterEach(() => setSuperoneMcpBridgeRuntime(null))

  it.each([
    { agentId: 'grok-build', resumeSessionId: 'existing', appended: true },
    { agentId: 'opencode', resumeSessionId: undefined, appended: true },
    { agentId: 'grok-build', resumeSessionId: undefined, appended: false },
  ])('preserves host instructions for $agentId resume=$resumeSessionId', async ({ agentId, resumeSessionId, appended }) => {
    const captured: CapturedRequests = { newSession: null, prompts: [], notifications: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId, command: 'unused', defaultCwd: '/tmp/proj' },
      superoneSessionId: 'host-context-test',
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      systemPromptAppend: 'Use the newly selected project instructions.',
      resumeSessionId,
      streamFactory: async () => makeEchoAgentStream(captured, { loadSession: true }),
    })
    try {
      await runtime.prompt('hello', 'context-message', () => {})
      const text = captured.prompts.flat().map((block) => block.text ?? '').join('\n')
      expect(text.includes('Use the newly selected project instructions.')).toBe(appended)
      if (agentId === 'grok-build' && !resumeSessionId) {
        expect(text.includes('<superone-host-context>')).toBe(false)
        expect((captured.newSession?._meta as { rules?: string } | undefined)?.rules)
          .toBe(acpHostContextText('Use the newly selected project instructions.'))
      }
    } finally {
      await runtime.close()
    }
  })

  async function run(opts: {
    captured: CapturedRequests
    superoneSessionId?: string
    additionalRoots?: string[]
    agentCapabilities?: Record<string, unknown>
    prompts?: string[]
  }) {
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'opencode', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      superoneSessionId: opts.superoneSessionId,
      additionalRoots: opts.additionalRoots,
      streamFactory: async () => makeEchoAgentStream(opts.captured, opts.agentCapabilities),
    })
    for (const [i, text] of (opts.prompts ?? []).entries()) {
      await runtime.prompt(text, `msg-${i + 1}`, () => {})
    }
    await runtime.close()
    await new Promise((r) => setTimeout(r, 0))
  }

  it('attaches the superone MCP server to session/new with env as an ACP name/value array', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [] }
    await run({ captured, superoneSessionId: 'sid-42' })

    const servers = captured.newSession?.mcpServers as Array<Record<string, unknown>>
    expect(servers).toHaveLength(1)
    expect(servers[0].name).toBe('superone')
    expect(servers[0].command).toBe('/fake/node')
    expect(servers[0].args).toEqual(['/fake/bridge.js'])
    // ACP's McpServerStdio.env is Array<EnvVariable>, not the Record shape Codex uses.
    expect(servers[0].env).toEqual(
      expect.arrayContaining([
        { name: 'SUPERONE_MCP_SESSION_ID', value: 'sid-42' },
        { name: 'SUPERONE_MCP_IPC_TOKEN', value: deriveSuperoneMcpSessionToken('tok-abc', 'sid-42') },
        { name: 'SUPERONE_MCP_IPC_ENDPOINT', value: bridge.endpoint },
      ]),
    )
  })

  it('sends no MCP server when the session has no superone id', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [] }
    await run({ captured })
    expect(captured.newSession?.mcpServers).toEqual([])
  })

  it('loads an existing session when loadSession is advertised and resumeSessionId is set', async () => {
    const loadCapture: CapturedLoad = { loads: [], news: 0 }
    const captured: CapturedRequests = { newSession: null, prompts: [] }
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      superoneSessionId: 'sid-load',
      resumeSessionId: 'prior-grok-session',
      streamFactory: async () => makeEchoAgentStream(
        captured,
        { loadSession: true },
        loadCapture,
      ),
    })
    expect(runtime.sessionId).toBe('prior-grok-session')
    expect(loadCapture.loads).toHaveLength(1)
    expect(loadCapture.loads[0]).toMatchObject({
      sessionId: 'prior-grok-session',
      cwd: '/tmp/proj',
    })
    expect(loadCapture.news).toBe(0)
    // Model catalog from load response configOptions
    expect(runtime.getModelConfig()?.selectedModelId).toBe('m1')
    await runtime.close()
  })

  it('delivers the first live chunk after a no-replay load', async () => {
    let notifyUpdate: ((text: string) => Promise<unknown>) | null = null
    const agentApp = agent({ name: 'live-after-load' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
      }))
      .onRequest(methods.agent.session.load, async (ctx) => {
        notifyUpdate = (text: string) => ctx.client.notify(methods.client.session.update, {
          sessionId: 'prior-session',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text },
          },
        })
        return {}
      })
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'should-not-new' }))
      .onNotification(methods.agent.session.cancel, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const texts: string[] = []
    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'opencode', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      resumeSessionId: 'prior-session',
      onSessionEvent: (event) => {
        if (event.type !== 'content_delta' || event.delta.type !== 'text') return
        texts.push(event.delta.text)
      },
      streamFactory: async () => ({
        stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
        dispose: () => {},
      }),
    })
    expect(notifyUpdate).not.toBeNull()
    await notifyUpdate!('FIRST-LIVE-CHUNK')
    await notifyUpdate!('SECOND-LIVE-CHUNK')
    await vi.waitFor(() => {
      expect(texts).toEqual(['FIRST-LIVE-CHUNK', 'SECOND-LIVE-CHUNK'])
    })
    await runtime.close()
  })

  it('falls back to session/new when session/load fails', async () => {
    const loadCapture: CapturedLoad = { loads: [], news: 0 }
    const captured: CapturedRequests = { newSession: null, prompts: [] }
    // Agent advertises loadSession but rejects the load request.
    const agentApp = agent({ name: 'fail-load' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
      }))
      .onRequest(methods.agent.session.load, async () => {
        loadCapture.loads.push({})
        throw new Error('unknown session')
      })
      .onRequest(methods.agent.session.new, async (ctx) => {
        loadCapture.news += 1
        captured.newSession = ctx.params as Record<string, unknown>
        return { sessionId: 'fresh-session' }
      })
      .onRequest(methods.agent.session.prompt, async () => ({ stopReason: 'end_turn' as const }))
      .onNotification(methods.agent.session.cancel, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable)

    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      resumeSessionId: 'missing-id',
      streamFactory: async () => ({
        stream: clientStream,
        dispose: () => {
          try { void clientToAgent.writable.close().catch(() => undefined) } catch { /* */ }
          try { void agentToClient.writable.close().catch(() => undefined) } catch { /* */ }
        },
      }),
    })
    expect(runtime.sessionId).toBe('fresh-session')
    expect(loadCapture.loads.length).toBe(1)
    expect(loadCapture.news).toBe(1)
    await runtime.close()
  })

  it('appends user MCP configs after superone when listMcpConfigs returns servers', async () => {
    const { listMcpConfigs } = await import('../mcp/mcp-config-service')
    vi.mocked(listMcpConfigs).mockReturnValueOnce([
      {
        name: 'github',
        type: 'stdio',
        scope: 'user',
        command: 'gh-mcp',
        args: [],
        env: { TOKEN: 't' },
      },
      {
        name: 'linear',
        type: 'http',
        scope: 'user',
        url: 'https://mcp.linear.app',
      },
    ])

    const captured: CapturedRequests = { newSession: null, prompts: [] }
    await run({
      captured,
      superoneSessionId: 'sid-mcp',
      agentCapabilities: {
        mcpCapabilities: { http: true, sse: false },
      },
    })

    const servers = captured.newSession?.mcpServers as Array<Record<string, unknown>>
    expect(servers.map((s) => s.name)).toEqual(['superone', 'github', 'linear'])
    expect(servers[1]).toMatchObject({
      name: 'github',
      command: 'gh-mcp',
      env: [{ name: 'TOKEN', value: 't' }],
    })
    expect(servers[2]).toMatchObject({
      type: 'http',
      name: 'linear',
      url: 'https://mcp.linear.app',
    })
  })

  it.each([
    ['trust', 'grok-build', ['superone', 'user-gh'], ['superone', 'user-gh', 'repo-local']],
    ['reject', 'grok-build', ['superone', 'user-gh'], null],
    ['omit', 'grok-build', ['superone', 'user-gh'], null],
    ['trust', 'opencode', ['superone', 'user-gh', 'repo-local'], null],
  ] as const)('gates project MCP for %s on %s', async (trust, agentId, initialNames, updatedNames) => {
    const { listMcpConfigs } = await import('../mcp/mcp-config-service')
    vi.mocked(listMcpConfigs).mockImplementation(() => [
      { name: 'user-gh', type: 'stdio', scope: 'user', command: 'gh-mcp', args: [] },
      { name: 'repo-local', type: 'stdio', scope: 'project', command: 'repo-mcp', args: [] },
    ])
    const updates: Array<{ mcpServers?: Array<{ name?: string }> }> = []
    const captured: CapturedRequests = { newSession: null, prompts: [] }
    const updateWire = xaiExtWireMethod(XAI_UPDATE_MCP_SERVERS)
    const agentApp = agent({ name: 'mcp-trust' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.session.new, async (ctx) => {
        captured.newSession = ctx.params as Record<string, unknown>
        if (agentId === 'grok-build' && trust !== 'omit') {
          await ctx.client.request('_x.ai/folder_trust/request' as never, {
            cwd: '/tmp/proj',
            workspace: '/tmp/proj',
            config_kinds: ['mcp'],
          } as never)
        }
        return { sessionId: 'mcp-session' }
      })
      .onRequest(updateWire, (raw: unknown) => raw, async (ctx) => {
        updates.push(ctx.params as { mcpServers?: Array<{ name?: string }> })
        return { ok: true }
      })
      .onNotification(methods.agent.session.cancel, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    try {
      const runtime = await createDesktopAcpRuntime({
        launch: { agentId, command: 'unused', defaultCwd: '/tmp/proj' },
        permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
        superoneSessionId: 'sid-mcp-trust',
        ...(trust === 'omit' ? {} : { onFolderTrust: async () => (trust === 'reject' ? 'reject' : 'trust') }),
        streamFactory: async () => ({
          stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
          dispose: () => {},
        }),
      })
      const initial = captured.newSession?.mcpServers as Array<{ name: string }>
      expect(initial.map((s) => s.name)).toEqual(initialNames)
      if (updatedNames) {
        await vi.waitFor(() => expect(updates).toHaveLength(1))
        expect(updates[0]?.mcpServers?.map((s) => s.name)).toEqual(updatedNames)
      } else {
        await new Promise((r) => setTimeout(r, 30))
        expect(updates).toEqual([])
      }
      if (agentId === 'grok-build') {
        expect(runtime.allowsProjectMcp()).toBe(trust === 'trust')
        await runtime.updateMcpServers([
          { name: 'superone', command: 'node', args: [] },
          { name: 'user-gh', command: 'gh', args: [] },
          { name: 'repo-local', command: 'repo', args: [] },
        ])
        const expected = trust === 'trust'
          ? ['superone', 'user-gh', 'repo-local']
          : ['superone', 'user-gh']
        await vi.waitFor(() => {
          expect(updates.at(-1)?.mcpServers?.map((s) => s.name)).toEqual(expected)
        })
      }
      await runtime.close()
    } finally {
      vi.mocked(listMcpConfigs).mockImplementation(() => [])
    }
  })

  it('omits project MCP from grok session/load and a later refresh', async () => {
    const { listMcpConfigs } = await import('../mcp/mcp-config-service')
    vi.mocked(listMcpConfigs).mockImplementation(() => [
      { name: 'user-gh', type: 'stdio', scope: 'user', command: 'gh-mcp', args: [] },
      { name: 'repo-local', type: 'stdio', scope: 'project', command: 'repo-mcp', args: [] },
    ])
    const loads: Array<Record<string, unknown>> = []
    const updates: Array<{ mcpServers?: Array<{ name?: string }> }> = []
    const updateWire = xaiExtWireMethod(XAI_UPDATE_MCP_SERVERS)
    const agentApp = agent({ name: 'mcp-load-trust' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
      }))
      .onRequest(methods.agent.session.load, async (ctx) => {
        loads.push(ctx.params as Record<string, unknown>)
        await ctx.client.request('_x.ai/folder_trust/request' as never, {
          cwd: '/tmp/proj',
          workspace: '/tmp/proj',
          config_kinds: ['mcp'],
        } as never)
        return {}
      })
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'should-not-new' }))
      .onRequest(updateWire, (raw: unknown) => raw, async (ctx) => {
        updates.push(ctx.params as { mcpServers?: Array<{ name?: string }> })
        return { ok: true }
      })
      .onNotification(methods.agent.session.cancel, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    try {
      const runtime = await createDesktopAcpRuntime({
        launch: { agentId: 'grok-build', command: 'unused', defaultCwd: '/tmp/proj' },
        permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
        superoneSessionId: 'sid-mcp-load',
        resumeSessionId: 'prior-grok-session',
        onFolderTrust: async () => 'reject',
        streamFactory: async () => ({
          stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
          dispose: () => {},
        }),
      })
      const loaded = loads[0]?.mcpServers as Array<{ name: string }>
      expect(loaded.map((s) => s.name)).toEqual(['superone', 'user-gh'])
      expect(runtime.allowsProjectMcp()).toBe(false)
      await runtime.updateMcpServers([
        { name: 'superone', command: 'node', args: [] },
        { name: 'user-gh', command: 'gh', args: [] },
        { name: 'repo-local', command: 'repo', args: [] },
      ])
      await vi.waitFor(() => expect(updates).toHaveLength(1))
      expect(updates[0]?.mcpServers?.map((s) => s.name)).toEqual(['superone', 'user-gh'])
      await runtime.close()
    } finally {
      vi.mocked(listMcpConfigs).mockImplementation(() => [])
    }
  })

  it('appends the host-context block after the first non-slash prompt only', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [] }
    await run({ captured, superoneSessionId: 'sid-42', prompts: ['first', 'second'] })

    expect(captured.prompts).toHaveLength(2)
    expect(captured.prompts[0][0]).toEqual({ type: 'text', text: 'first' })
    expect(captured.prompts[0].at(-1)).toEqual({ type: 'text', text: ACP_SYSTEM_PROMPT_BLOCK })
    expect(captured.prompts[1].some((b) => b.text === ACP_SYSTEM_PROMPT_BLOCK)).toBe(false)
    expect(captured.prompts[1][0]).toEqual({ type: 'text', text: 'second' })
  })

  it('defers host-context when the first prompt is a slash command', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [] }
    await run({
      captured,
      superoneSessionId: 'sid-42',
      prompts: ['/goal Ship the login flow', 'hello'],
    })

    expect(captured.prompts[0]).toEqual([{ type: 'text', text: '/goal Ship the login flow' }])
    expect(captured.prompts[1][0]).toEqual({ type: 'text', text: 'hello' })
    expect(captured.prompts[1].at(-1)).toEqual({ type: 'text', text: ACP_SYSTEM_PROMPT_BLOCK })
  })

  it('omits the host-context block when no MCP server is attached', async () => {
    const captured: CapturedRequests = { newSession: null, prompts: [] }
    // Without the tools the block names, the instructions would point nowhere.
    await run({ captured, prompts: ['first'] })
    expect(captured.prompts[0].some((b) => b.text === ACP_SYSTEM_PROMPT_BLOCK)).toBe(false)
  })

  it('sends additionalDirectories only when the agent advertises the capability', async () => {
    const withCap: CapturedRequests = { newSession: null, prompts: [] }
    await run({
      captured: withCap,
      superoneSessionId: 'sid-42',
      additionalRoots: ['/tmp/other'],
      agentCapabilities: { sessionCapabilities: { additionalDirectories: {} } },
    })
    expect(withCap.newSession?.additionalDirectories).toEqual(['/tmp/other'])

    // grok-build advertises `sessionCapabilities: {}` — extra roots must be dropped.
    const withoutCap: CapturedRequests = { newSession: null, prompts: [] }
    await run({
      captured: withoutCap,
      superoneSessionId: 'sid-42',
      additionalRoots: ['/tmp/other'],
      agentCapabilities: { sessionCapabilities: {} },
    })
    expect(withoutCap.newSession?.additionalDirectories).toBeUndefined()
  })

  it('forwards additionalDirectories on antigravity session/resume only when advertised', async () => {
    const resumeCalls: Array<Record<string, unknown>> = []
    const runAntigravityResume = async (agentCapabilities: Record<string, unknown>) => {
      const resumeMethod =
        (methods.agent.session as Record<string, unknown>).resume ?? 'session/resume'
      const agentApp = agent({ name: 'antigravity-resume-dirs' })
        .onRequest(methods.agent.initialize, async () => ({
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities,
        }))
        .onRequest(methods.agent.authenticate, async () => ({}))
        .onRequest(resumeMethod as never, async (ctx: { params: Record<string, unknown> }) => {
          resumeCalls.push(ctx.params)
          return {}
        })
        .onRequest(methods.agent.session.new, async () => ({ sessionId: 'fallback-new' }))
        .onNotification(methods.agent.session.cancel, async () => {})

      const clientToAgent = new TransformStream<Uint8Array>()
      const agentToClient = new TransformStream<Uint8Array>()
      agentApp.connect(
        ndJsonStream(agentToClient.writable, clientToAgent.readable),
      )
      const runtime = await createDesktopAcpRuntime({
        launch: { agentId: 'antigravity', command: 'unused', defaultCwd: '/tmp/proj' },
        permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
        resumeSessionId: 'prior-agy-session',
        additionalRoots: ['/tmp/other'],
        streamFactory: async () => ({
          stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
          dispose: () => {},
        }),
      })
      await runtime.close()
    }

    await runAntigravityResume({ sessionCapabilities: { additionalDirectories: {} } })
    expect(resumeCalls[0]?.additionalDirectories).toEqual(['/tmp/other'])

    await runAntigravityResume({ sessionCapabilities: {} })
    expect(resumeCalls[1]?.additionalDirectories).toBeUndefined()
  })

  it('forwards disk MCP configs on antigravity session/new and session/resume', async () => {
    const { listMcpConfigs } = await import('../mcp/mcp-config-service')
    vi.mocked(listMcpConfigs).mockImplementation(() => [
      { name: 'user-gh', type: 'stdio', scope: 'user', command: 'gh-mcp', args: [] },
      { name: 'repo-local', type: 'stdio', scope: 'project', command: 'repo-mcp', args: [] },
    ])
    const newCalls: Array<Record<string, unknown>> = []
    const resumeCalls: Array<Record<string, unknown>> = []
    const resumeMethod =
      (methods.agent.session as Record<string, unknown>).resume ?? 'session/resume'
    const runSession = async (resumeSessionId?: string) => {
      const agentApp = agent({ name: 'antigravity-disk-mcp' })
        .onRequest(methods.agent.initialize, async () => ({
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: {},
        }))
        .onRequest(methods.agent.authenticate, async () => ({}))
        .onRequest(resumeMethod as never, async (ctx: { params: Record<string, unknown> }) => {
          resumeCalls.push(ctx.params)
          return {}
        })
        .onRequest(methods.agent.session.new, async (ctx) => {
          newCalls.push(ctx.params as Record<string, unknown>)
          return { sessionId: 'agy-new' }
        })
        .onNotification(methods.agent.session.cancel, async () => {})

      const clientToAgent = new TransformStream<Uint8Array>()
      const agentToClient = new TransformStream<Uint8Array>()
      agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
      const runtime = await createDesktopAcpRuntime({
        launch: { agentId: 'antigravity', command: 'unused', defaultCwd: '/tmp/proj' },
        permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
        resumeSessionId,
        streamFactory: async () => ({
          stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
          dispose: () => {},
        }),
      })
      await runtime.close()
    }

    try {
      await runSession()
      await runSession('prior-agy-session')
      const names = (calls: Array<Record<string, unknown>>) =>
        (calls[0]?.mcpServers as Array<{ name: string }>).map((server) => server.name)
      expect(names(newCalls)).toEqual(['user-gh', 'repo-local'])
      expect(names(resumeCalls)).toEqual(['user-gh', 'repo-local'])
    } finally {
      vi.mocked(listMcpConfigs).mockImplementation(() => [])
    }
  })

  it('keeps antigravity reasoning and markdown chunks on the primary message when chunks carry distinct messageIds', async () => {
    const agentApp = agent({ name: 'antigravity-single-bubble' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
      }))
      .onRequest(methods.agent.authenticate, async () => ({}))
      .onRequest(methods.agent.session.new, async () => ({ sessionId: 'agy-s1' }))
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        const send = (update: Record<string, unknown>) =>
          ctx.client.notify(methods.client.session.update, {
            sessionId: 'agy-s1',
            update: update as never,
          })
        await send({
          sessionUpdate: 'agent_thought_chunk',
          messageId: 'thought-1',
          content: { type: 'text', text: 'First thinking' },
        })
        await send({
          sessionUpdate: 'agent_message_chunk',
          messageId: 'msg-1',
          content: { type: 'text', text: 'First reply' },
        })
        await send({
          sessionUpdate: 'tool_call',
          toolCallId: 'call-1',
          title: 'Read',
          status: 'in_progress',
        })
        await send({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-1',
          status: 'completed',
          rawOutput: { content: 'ok' },
        })
        await send({
          sessionUpdate: 'agent_thought_chunk',
          messageId: 'thought-2',
          content: { type: 'text', text: 'Second thinking' },
        })
        await send({
          sessionUpdate: 'agent_message_chunk',
          messageId: 'msg-2',
          content: { type: 'text', text: 'Final reply' },
        })
        return { stopReason: 'end_turn' as const }
      })
      .onNotification(methods.agent.session.cancel, async () => {})

    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    agentApp.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))

    const runtime = await createDesktopAcpRuntime({
      launch: { agentId: 'antigravity', command: 'unused', defaultCwd: '/tmp/proj' },
      permission: { request: async () => ({ outcome: { outcome: 'cancelled' } }) },
      streamFactory: async () => ({
        stream: ndJsonStream(clientToAgent.writable, agentToClient.readable),
        dispose: () => {},
      }),
    })

    const events: AgentEvent[] = []
    await runtime.prompt('hi', 'primary-msg-1', (event) => {
      events.push(event)
    })

    expect(events.filter((e) => e.type === 'message_start')).toEqual([])
    const contentEvents = events.filter((e) => e.type === 'content_delta')
    expect(contentEvents.length).toBeGreaterThanOrEqual(4)
    expect(new Set(contentEvents.map((e) => e.messageId))).toEqual(new Set(['primary-msg-1']))
    expect(events.filter((e) => e.type === 'message_complete')).toEqual([
      { type: 'message_complete', messageId: 'primary-msg-1' },
    ])

    await runtime.close()
  })
})
