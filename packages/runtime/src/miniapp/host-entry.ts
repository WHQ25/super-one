import { pathToFileURL } from 'node:url'
import type {
  SuperOneMiniAppClientInfo,
  SuperOneMiniAppContext,
  SuperOneMiniAppDisposable,
  SuperOneMiniAppModule,
  SuperOneMiniAppRpcContext,
  SuperOneMiniAppToolContext,
} from '@superone/shared/miniapp-host-api'

type InboundMessage =
  | { type: 'rpc-call'; invocationId: string; method: string; params?: unknown; clientId: string; sessionId?: string }
  | { type: 'rpc-abort'; invocationId: string }
  | { type: 'tool-call'; callId: string; tool: string; args: Record<string, unknown>; session?: { sessionId: string } }
  | { type: 'tool-abort'; callId: string }
  | { type: 'client-connect'; client: SuperOneMiniAppClientInfo }
  | { type: 'client-disconnect'; clientId: string }
  | { type: 'state-response'; requestId: string; result?: unknown; error?: string }
  | { type: 'deactivate' }

if (typeof process.send !== 'function') {
  throw new Error('MiniApp Host requires a Node.js IPC channel (child_process.fork)')
}

const send = (message: Record<string, unknown>): void => {
  if (typeof process.send === 'function' && process.connected) {
    process.send(message)
  }
}

function requiredEnv(key: string): string {
  const value = process.env[key]
  if (!value) throw new Error(`Missing MiniApp Host env var: ${key}`)
  return value
}

const appId = requiredEnv('SUPERONE_MINIAPP_APP_ID')
const environmentId = requiredEnv('SUPERONE_MINIAPP_ENVIRONMENT_ID')
const projectIdRaw = process.env.SUPERONE_MINIAPP_PROJECT_ID ?? ''
const projectId = projectIdRaw.length > 0 ? projectIdRaw : null
const rootPath = requiredEnv('SUPERONE_MINIAPP_PROJECT_DIR')
const appPath = requiredEnv('SUPERONE_MINIAPP_APP_PATH')
const entryPath = requiredEnv('SUPERONE_MINIAPP_ENTRY_PATH')
const workspaceStoragePath = requiredEnv('SUPERONE_MINIAPP_WORKSPACE_STORAGE_PATH')
const globalStoragePath = requiredEnv('SUPERONE_MINIAPP_GLOBAL_STORAGE_PATH')
const version = requiredEnv('SUPERONE_MINIAPP_VERSION')
const os = process.env.SUPERONE_MINIAPP_OS ?? process.platform
const arch = process.env.SUPERONE_MINIAPP_ARCH ?? process.arch

const toolHandlers = new Map<string, (args: Record<string, unknown>, ctx: SuperOneMiniAppToolContext) => unknown | Promise<unknown>>()
const rpcHandlers = new Map<string, (params: unknown, ctx: SuperOneMiniAppRpcContext) => unknown | Promise<unknown>>()
const toolCalls = new Map<string, AbortController>()
const rpcCalls = new Map<string, AbortController>()
const connectedClients = new Map<string, SuperOneMiniAppClientInfo>()
const connectHandlers = new Set<(client: SuperOneMiniAppClientInfo) => void>()
const disconnectHandlers = new Set<(clientId: string) => void>()
const subscriptions: SuperOneMiniAppDisposable[] = []
const pendingState = new Map<string, { resolve(value: unknown): void; reject(err: Error): void }>()
let stateSeq = 0
let appModule: SuperOneMiniAppModule | null = null

function disposable(dispose: () => void | Promise<void>): SuperOneMiniAppDisposable {
  return { dispose }
}

function requestState(scope: 'workspace' | 'global', op: 'get' | 'update' | 'keys', key?: string, value?: unknown): Promise<unknown> {
  const requestId = String(++stateSeq)
  return new Promise((resolve, reject) => {
    pendingState.set(requestId, { resolve, reject })
    send({ type: 'state-request', requestId, scope, op, key, value })
  })
}

function createState(scope: 'workspace' | 'global') {
  return {
    get<T = unknown>(key: string): Promise<T | undefined> {
      return requestState(scope, 'get', key) as Promise<T | undefined>
    },
    update(key: string, value: unknown | undefined): Promise<void> {
      return requestState(scope, 'update', key, value) as Promise<void>
    },
    keys(): Promise<string[]> {
      return requestState(scope, 'keys') as Promise<string[]>
    },
  }
}

const context: SuperOneMiniAppContext = {
  appId,
  appPath,
  version,
  environment: {
    environmentId,
    platform: { os, arch },
  },
  workspace: {
    projectId,
    rootPath,
    storagePath: workspaceStoragePath,
  },
  globalStoragePath,
  workspaceState: createState('workspace'),
  globalState: createState('global'),
  tools: {
    handle(name, handler) {
      if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Invalid tool name: ${name}`)
      if (toolHandlers.has(name)) throw new Error(`Tool already registered: ${name}`)
      toolHandlers.set(name, handler)
      return disposable(() => {
        if (toolHandlers.get(name) === handler) toolHandlers.delete(name)
      })
    },
  },
  rpc: {
    handle(method, handler) {
      if (!method || typeof method !== 'string') throw new Error(`Invalid RPC method: ${String(method)}`)
      if (rpcHandlers.has(method)) throw new Error(`RPC method already registered: ${method}`)
      const wrapped = handler as (params: unknown, ctx: SuperOneMiniAppRpcContext) => unknown | Promise<unknown>
      rpcHandlers.set(method, wrapped)
      return disposable(() => {
        if (rpcHandlers.get(method) === wrapped) rpcHandlers.delete(method)
      })
    },
  },
  events: {
    emit(event, payload) {
      send({ type: 'event', event: String(event), payload })
    },
    emitTo(clientId, event, payload) {
      send({ type: 'event', event: String(event), payload, targetClientId: String(clientId) })
    },
  },
  clients: {
    list() {
      return [...connectedClients.values()]
    },
    onConnect(handler) {
      connectHandlers.add(handler)
      return disposable(() => {
        connectHandlers.delete(handler)
      })
    },
    onDisconnect(handler) {
      disconnectHandlers.add(handler)
      return disposable(() => {
        disconnectHandlers.delete(handler)
      })
    },
  },
  subscriptions,
  setStatus(text) {
    send({ type: 'status', text: String(text).slice(0, 120) })
  },
}

const REMOVED_V1_PROPERTIES = ['host', 'agent', 'layout', 'composer', 'locale', 'webview'] as const
for (const key of REMOVED_V1_PROPERTIES) {
  Object.defineProperty(context, key, {
    enumerable: false,
    configurable: false,
    get() {
      throw new Error(
        `context.${key} was removed in Mini-App API v2. Move UI and client-shell calls to window.superone.${key === 'webview' ? 'backend' : key} in the frontend.`,
      )
    },
  })
}

async function deactivate(): Promise<void> {
  try {
    await appModule?.deactivate?.()
  } finally {
    for (const entry of subscriptions.splice(0).reverse()) {
      try { await entry.dispose() } catch { /* guest dispose failure stays local */ }
    }
    toolHandlers.clear()
    rpcHandlers.clear()
    connectedClients.clear()
    connectHandlers.clear()
    disconnectHandlers.clear()
    for (const controller of toolCalls.values()) controller.abort()
    toolCalls.clear()
    for (const controller of rpcCalls.values()) controller.abort()
    rpcCalls.clear()
    for (const pending of pendingState.values()) {
      pending.reject(new Error('MiniApp Host is shutting down'))
    }
    pendingState.clear()
  }
}

process.on('message', async (raw: unknown) => {
  const message = raw as InboundMessage
  if (!message || typeof message.type !== 'string') return

  if (message.type === 'rpc-call') {
    const handler = rpcHandlers.get(message.method)
    if (!handler) {
      send({ type: 'rpc-result', invocationId: message.invocationId, error: `Mini-app did not register RPC method: ${message.method}` })
      return
    }
    const controller = new AbortController()
    rpcCalls.set(message.invocationId, controller)
    try {
      const result = await handler(message.params, {
        clientId: message.clientId,
        ...(message.sessionId ? { sessionId: message.sessionId } : {}),
        signal: controller.signal,
      })
      send({ type: 'rpc-result', invocationId: message.invocationId, result })
    } catch (error) {
      send({
        type: 'rpc-result',
        invocationId: message.invocationId,
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      rpcCalls.delete(message.invocationId)
    }
    return
  }

  if (message.type === 'rpc-abort') {
    rpcCalls.get(message.invocationId)?.abort()
    return
  }

  if (message.type === 'tool-call') {
    const handler = toolHandlers.get(message.tool)
    if (!handler) {
      send({ type: 'tool-result', callId: message.callId, error: `Mini-app did not register tool: ${message.tool}` })
      return
    }
    const controller = new AbortController()
    toolCalls.set(message.callId, controller)
    try {
      const result = await handler(message.args ?? {}, {
        session: { sessionId: message.session?.sessionId ?? '' },
        callId: message.callId,
        signal: controller.signal,
      })
      send({ type: 'tool-result', callId: message.callId, result })
    } catch (error) {
      send({
        type: 'tool-result',
        callId: message.callId,
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      toolCalls.delete(message.callId)
    }
    return
  }

  if (message.type === 'tool-abort') {
    toolCalls.get(message.callId)?.abort()
    return
  }

  if (message.type === 'client-connect') {
    connectedClients.set(message.client.clientId, message.client)
    for (const handler of [...connectHandlers]) {
      try { handler(message.client) } catch { /* guest connect handler stays local */ }
    }
    return
  }

  if (message.type === 'client-disconnect') {
    connectedClients.delete(message.clientId)
    for (const handler of [...disconnectHandlers]) {
      try { handler(message.clientId) } catch { /* guest disconnect handler stays local */ }
    }
    return
  }

  if (message.type === 'state-response') {
    const pending = pendingState.get(message.requestId)
    if (!pending) return
    pendingState.delete(message.requestId)
    if (message.error) pending.reject(new Error(message.error))
    else pending.resolve(message.result)
    return
  }

  if (message.type === 'deactivate') {
    await deactivate()
    process.exit(0)
  }
})

try {
  const loaded = (await import(pathToFileURL(entryPath).href)) as Partial<SuperOneMiniAppModule>
  if (typeof loaded.activate !== 'function') {
    throw new Error(`MiniApp Host entry must export activate(context): ${entryPath}`)
  }
  appModule = loaded as SuperOneMiniAppModule
  await appModule.activate(context)
  send({ type: 'ready' })
} catch (error) {
  send({
    type: 'activation-error',
    error: error instanceof Error ? (error.stack ?? error.message) : String(error),
  })
  setImmediate(() => process.exit(1))
}

process.once('SIGTERM', () => {
  void deactivate().finally(() => process.exit(0))
})
