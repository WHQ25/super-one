/**
 * Test support: an in-process ACP agent for `AcpRuntimeOptions.streamFactory`.
 * Each factory call is one agent "process"; `state` records what the client sent.
 */
import {
  agent,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type AgentContext,
} from '@agentclientprotocol/sdk'
import { xaiExtWireMethod, XAI_YOLO_MODE_CHANGED } from '../acp-xai-extensions'
import { XAI_INTERJECT } from '../acp-xai-session-ops'

export const YOLO_WIRE = xaiExtWireMethod(XAI_YOLO_MODE_CHANGED)
const INTERJECT_WIRE = xaiExtWireMethod(XAI_INTERJECT)

export type PromptScript = (client: AgentContext, sessionId: string, state: AgentState) => Promise<string>

export interface AgentState {
  processes: number
  newSessions: Array<Record<string, unknown>>
  loads: Array<Record<string, unknown>>
  resumes: Array<Record<string, unknown>>
  prompts: Array<Record<string, unknown>>
  notifications: Array<{ method: string; params: unknown }>
  interjects: Array<Record<string, unknown>>
  configSets: Array<Record<string, unknown>>
  cancels: number
  cancelled: (() => void) | null
  /** Ends the latest agent process's connection, as if it exited. */
  kill: () => void
}

/** One in-process ACP agent per `streamFactory` call, as one agent process per runtime. */
export function fakeAcpAgent(opts: {
  prompt?: PromptScript
  models?: boolean
  rejectModel?: boolean
  rejectLoad?: boolean
  rejectInterject?: boolean
  suggestion?: string
} = {}) {
  const state: AgentState = {
    processes: 0, newSessions: [], loads: [], resumes: [], prompts: [], notifications: [],
    interjects: [], configSets: [], cancels: 0, cancelled: null, kill: () => {},
  }
  const configOptions = opts.models
    ? [{ id: 'model', name: 'Model', category: 'model' as const, type: 'select' as const, currentValue: 'm1',
        options: [{ value: 'm1', name: 'Model 1' }, { value: 'm2', name: 'Model 2' }] }]
    : undefined
  const streamFactory = async () => {
    state.processes += 1
    const app = agent({ name: 'fake-agent' })
      .onRequest(methods.agent.initialize, async () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: false } },
      }))
      .onRequest(methods.agent.authenticate, async () => ({}))
      .onRequest(methods.agent.session.new, async (ctx) => {
        state.newSessions.push(ctx.params as Record<string, unknown>)
        return { sessionId: `agent-session-${state.newSessions.length}`, ...(configOptions ? { configOptions } : {}) }
      })
      .onRequest(methods.agent.session.load, async (ctx) => {
        state.loads.push(ctx.params as Record<string, unknown>)
        if (opts.rejectLoad) throw new Error('session not found')
        return {}
      })
      .onRequest(methods.agent.session.resume, async (ctx) => {
        state.resumes.push(ctx.params as Record<string, unknown>)
        return {}
      })
      .onRequest(methods.agent.session.setMode, async () => ({}))
      .onRequest(methods.agent.session.setConfigOption, async (ctx) => {
        if (opts.rejectModel) throw new Error('unknown model')
        state.configSets.push(ctx.params as Record<string, unknown>)
        return { configOptions: configOptions ?? [] }
      })
      .onRequest(methods.agent.session.prompt, async (ctx) => {
        state.prompts.push(ctx.params as Record<string, unknown>)
        const sessionId = String((ctx.params as { sessionId: string }).sessionId)
        const stopReason = opts.prompt
          ? await opts.prompt(ctx.client, sessionId, state)
          : await say(ctx.client, sessionId, `echo-${state.prompts.length}`)
        return { stopReason: stopReason as 'end_turn' }
      })
      .onNotification(methods.agent.session.cancel, async () => {
        state.cancels += 1
        state.cancelled?.()
      })
      .onNotification(YOLO_WIRE, (raw: unknown) => raw, async (ctx) => {
        state.notifications.push({ method: YOLO_WIRE, params: ctx.params })
      })
      .onRequest(INTERJECT_WIRE, (raw: unknown) => raw, async (ctx) => {
        if (opts.rejectInterject) throw new Error('interject unsupported')
        state.interjects.push(ctx.params as Record<string, unknown>)
        return {}
      })
      .onRequest(xaiExtWireMethod('x.ai/suggestPrompt'), (raw: unknown) => raw, async (ctx) => ({
        suggestion: opts.suggestion ?? null,
        generation: (ctx.params as { generation?: number }).generation,
      }))
    const clientToAgent = new TransformStream<Uint8Array>()
    const agentToClient = new TransformStream<Uint8Array>()
    const connection = app.connect(ndJsonStream(agentToClient.writable, clientToAgent.readable))
    // Ending the agent's output is what the client sees when the process exits.
    let stdout: TransformStreamDefaultController<Uint8Array> | null = null
    const toClient = agentToClient.readable.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      start: (controller) => { stdout = controller },
    }))
    const kill = () => {
      connection.close()
      stdout?.terminate()
    }
    state.kill = kill
    return {
      stream: ndJsonStream(clientToAgent.writable, toClient),
      dispose: kill,
    }
  }
  return { state, streamFactory }
}

export async function say(client: AgentContext, sessionId: string, text: string): Promise<string> {
  await client.notify(methods.client.session.update, {
    sessionId,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
  })
  return 'end_turn'
}

/** Waits for `session/cancel`, then ends the prompt as cancelled. */
export function untilCancelled(state: AgentState): Promise<string> {
  return new Promise((resolve) => { state.cancelled = () => resolve('cancelled') })
}
