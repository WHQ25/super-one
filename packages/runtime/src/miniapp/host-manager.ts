import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { MiniAppClientInfo, MiniAppHostInfo, MiniAppHostLogEvent } from '@superone/shared/miniapp-types'
import { miniAppInstanceId } from '@superone/shared/miniapp-url'
import {
  buildHostChildEnv,
  clearEarlyCancellations,
  clearInstanceClients,
  defaultEntryModulePath,
  defaultExecArgv,
  rejectAllPending,
  sendHostMessage,
  snapshotHostInstance,
  terminateHostProcess,
  type HostInstance,
  type MiniAppHostManagerOptions as BaseOptions,
  type MiniAppHostStartArgs,
  type MiniAppProcessSpawner,
} from './host-types'
import type { MiniAppStateOp, MiniAppStateScope, MiniAppStateStore } from './state'

const DEFAULT_TOOL_TIMEOUT_MS = 120_000
const DEFAULT_RPC_TIMEOUT_MS = 30_000
const DEFAULT_STOP_GRACE_MS = 2_000
const DEFAULT_DISCONNECT_GRACE_MS = 10_000

export type MiniAppHostManagerOptions = BaseOptions & {
  stateStore: MiniAppStateStore
}

export type { MiniAppHostStartArgs, MiniAppProcessSpawner, MiniAppSpawnConfig } from './host-types'

export class MiniAppHostManager {
  private readonly environmentId: string
  private readonly version: string
  private readonly stateStore: MiniAppStateStore
  private readonly entryModulePath: string
  private readonly execPath: string
  private readonly execArgv?: string[]
  private readonly spawner: MiniAppProcessSpawner
  private readonly disconnectGraceMs: number
  private readonly toolTimeoutMs: number
  private readonly rpcTimeoutMs: number
  private readonly stopGraceMs: number
  private readonly onHostsChanged?: (hosts: MiniAppHostInfo[]) => void
  private readonly onHostLog?: (log: MiniAppHostLogEvent) => void
  private readonly onEvent?: MiniAppHostManagerOptions['onEvent']
  private readonly instances = new Map<string, HostInstance>()
  private readonly restartArgs = new Map<string, MiniAppHostStartArgs>()
  private readonly earlyCancelledRpc = new Set<string>()

  constructor(opts: MiniAppHostManagerOptions) {
    this.environmentId = opts.environmentId
    this.version = opts.version
    this.stateStore = opts.stateStore
    this.entryModulePath = opts.entryModulePath ?? defaultEntryModulePath()
    this.execPath = opts.execPath ?? process.execPath
    this.execArgv = opts.execArgv
    this.spawner = opts.spawner ?? ((config) => fork(config.entryModulePath, [], {
      cwd: config.cwd,
      env: config.env,
      execPath: config.execPath,
      execArgv: config.execArgv,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    }))
    this.disconnectGraceMs = opts.disconnectGraceMs ?? DEFAULT_DISCONNECT_GRACE_MS
    this.toolTimeoutMs = opts.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
    this.rpcTimeoutMs = opts.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
    this.stopGraceMs = opts.stopGraceMs ?? DEFAULT_STOP_GRACE_MS
    this.onHostsChanged = opts.onHostsChanged
    this.onHostLog = opts.onHostLog
    this.onEvent = opts.onEvent
  }

  private key(projectId: string | null, appId: string): string {
    return miniAppInstanceId(projectId, appId)
  }

  private emitHosts(): void {
    this.onHostsChanged?.(this.listHosts())
  }

  private emitLog(args: MiniAppHostStartArgs, level: MiniAppHostLogEvent['level'], text: string, reset?: true): void {
    if (!args.devLogs || !text) return
    this.onHostLog?.({
      appId: args.appId,
      projectDir: args.projectDir,
      level,
      text: text.slice(0, 4000),
      ...(reset ? { reset } : {}),
    })
  }

  private handleMessage(instance: HostInstance, raw: unknown): void {
    const message = raw as Record<string, unknown>
    const instanceKey = this.key(instance.projectId, instance.appId)
    switch (message?.type) {
      case 'ready':
        instance.ready = true
        instance.resolveReady()
        for (const client of instance.clients.values()) {
          sendHostMessage(instance, {
            type: 'client-connect',
            client: {
              clientId: client.clientId,
              surface: client.surface,
              ...(client.sessionId ? { sessionId: client.sessionId } : {}),
            },
          })
        }
        this.emitHosts()
        return
      case 'activation-error': {
        this.restartArgs.delete(instanceKey)
        const errText = `Mini-app activation failed: ${String(message.error ?? 'unknown error')}`
        instance.rejectReady(new Error(errText))
        rejectAllPending(instance.pendingTools, errText)
        rejectAllPending(instance.pendingRpc, errText)
        this.emitLog(instance, 'error', errText)
        return
      }
      case 'tool-result': {
        const pending = instance.pendingTools.get(String(message.callId ?? ''))
        if (!pending) return
        clearTimeout(pending.timer)
        instance.pendingTools.delete(String(message.callId ?? ''))
        if (message.error) {
          this.emitLog(instance, 'error', `tool failed: ${String(message.error)}`)
          pending.reject(new Error(String(message.error)))
        } else {
          pending.resolve(message.result)
        }
        return
      }
      case 'rpc-result': {
        const id = String(message.invocationId ?? '')
        const pending = instance.pendingRpc.get(id)
        if (!pending) return
        clearTimeout(pending.timer)
        instance.pendingRpc.delete(id)
        if (message.error) pending.reject(new Error(String(message.error)))
        else pending.resolve(message.result)
        return
      }
      case 'event': {
        const eventName = String(message.event ?? '')
        if (!eventName) return
        this.onEvent?.(instance.projectId, instance.appId, {
          event: eventName,
          payload: message.payload,
          ...(typeof message.targetClientId === 'string' ? { targetClientId: message.targetClientId } : {}),
        })
        return
      }
      case 'state-request': {
        const requestId = String(message.requestId ?? '')
        void Promise.resolve()
          .then(() => this.stateStore.handleRequest(
            instance.appId,
            instance,
            message.scope as MiniAppStateScope,
            message.op as MiniAppStateOp,
            message.key as string | undefined,
            message.value,
          ))
          .then((result) => sendHostMessage(instance, { type: 'state-response', requestId, result }))
          .catch((error) => sendHostMessage(instance, {
            type: 'state-response',
            requestId,
            error: error instanceof Error ? error.message : String(error),
          }))
        return
      }
      case 'status':
        instance.statusText = String(message.text ?? '').slice(0, 120)
        this.emitHosts()
        return
    }
  }

  startHost(args: MiniAppHostStartArgs): MiniAppHostInfo {
    const instanceKey = this.key(args.projectId, args.appId)
    const existing = this.instances.get(instanceKey)
    if (existing?.alive) return snapshotHostInstance(existing)
    this.restartArgs.set(instanceKey, args)

    const child = this.spawner({
      entryModulePath: this.entryModulePath,
      cwd: args.projectDir,
      env: buildHostChildEnv(args, this.environmentId, this.version),
      execPath: this.execPath,
      execArgv: this.execArgv ?? defaultExecArgv(this.entryModulePath),
    })

    let resolveReady!: () => void
    let rejectReady!: (error: Error) => void
    const readyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    void readyPromise.catch(() => { })

    const instance: HostInstance = {
      ...args,
      process: child,
      since: Date.now(),
      alive: true,
      ready: false,
      readyPromise,
      resolveReady,
      rejectReady,
      statusText: '',
      pendingTools: new Map(),
      pendingRpc: new Map(),
      clients: new Map(),
    }
    this.instances.set(instanceKey, instance)

    child.on('message', (message) => this.handleMessage(instance, message))
    child.on('error', () => { })
    child.on('exit', (code) => {
      instance.alive = false
      if (this.instances.get(instanceKey) !== instance) return
      const err = new Error(`Mini-app '${args.appId}' exited with code ${String(code)}`)
      this.emitLog(instance, 'error', err.message)
      if (!instance.ready) instance.rejectReady(err)
      rejectAllPending(instance.pendingTools, err.message)
      rejectAllPending(instance.pendingRpc, err.message)
      clearInstanceClients(instance)
      clearEarlyCancellations(this.earlyCancelledRpc, instanceKey)
      this.instances.delete(instanceKey)
      this.stateStore.closePaths(instance)
      this.emitHosts()
    })
    child.stdout?.on('data', (chunk) => this.emitLog(args, 'info', String(chunk).trimEnd()))
    child.stderr?.on('data', (chunk) => this.emitLog(args, 'error', String(chunk).trimEnd()))

    this.emitHosts()
    return snapshotHostInstance(instance)
  }

  private resolveRunning(projectId: string | null, appId: string): HostInstance | null {
    const instanceKey = this.key(projectId, appId)
    const current = this.instances.get(instanceKey)
    if (current?.alive) return current
    const args = this.restartArgs.get(instanceKey)
    if (!args) return null
    this.startHost(args)
    return this.instances.get(instanceKey) ?? null
  }

  listHosts(): MiniAppHostInfo[] {
    return [...this.instances.values()].filter((instance) => instance.alive).map(snapshotHostInstance)
  }

  attachClient(projectId: string | null, appId: string, client: MiniAppClientInfo & { clientSessionId?: string }): void {
    const instance = this.instances.get(this.key(projectId, appId))
    if (!instance?.alive) return
    const existing = instance.clients.get(client.clientId)
    if (existing?.disconnectTimer) {
      clearTimeout(existing.disconnectTimer)
      existing.disconnectTimer = undefined
    }
    const isNew = !existing
    instance.clients.set(client.clientId, { ...client })
    if (isNew && instance.ready) {
      sendHostMessage(instance, {
        type: 'client-connect',
        client: {
          clientId: client.clientId,
          surface: client.surface,
          ...(client.sessionId ? { sessionId: client.sessionId } : {}),
        },
      })
    }
  }

  detachClient(projectId: string | null, appId: string, clientId: string, immediate = false): void {
    const instance = this.instances.get(this.key(projectId, appId))
    if (!instance?.alive) return
    const attachment = instance.clients.get(clientId)
    if (!attachment) return
    if (attachment.disconnectTimer) {
      clearTimeout(attachment.disconnectTimer)
      attachment.disconnectTimer = undefined
    }
    const finalize = (): void => {
      if (this.instances.get(this.key(projectId, appId)) !== instance || !instance.alive) return
      if (!instance.clients.delete(clientId)) return
      sendHostMessage(instance, { type: 'client-disconnect', clientId })
      if (!instance.background && instance.clients.size === 0) {
        this.stopHost(projectId, appId, { respawnable: true })
      }
    }
    if (immediate || this.disconnectGraceMs <= 0) {
      finalize()
      return
    }
    attachment.disconnectTimer = setTimeout(finalize, this.disconnectGraceMs)
    attachment.disconnectTimer.unref?.()
  }

  cancelClientInvocations(clientSessionId: string): void {
    for (const instance of [...this.instances.values()]) {
      for (const [invocationId, pending] of [...instance.pendingRpc.entries()]) {
        if (pending.clientSessionId !== clientSessionId) continue
        clearTimeout(pending.timer)
        instance.pendingRpc.delete(invocationId)
        sendHostMessage(instance, { type: 'rpc-abort', invocationId })
        pending.reject(new Error('Client disconnected'))
      }
      for (const attachment of [...instance.clients.values()]) {
        if (attachment.clientSessionId !== clientSessionId) continue
        this.detachClient(instance.projectId, instance.appId, attachment.clientId, false)
      }
    }
  }

  async callRpc(input: {
    projectId: string | null
    appId: string
    invocationId: string
    method: string
    params?: unknown
    clientId: string
    sessionId?: string
    clientSessionId?: string
    signal?: AbortSignal
  }): Promise<unknown> {
    const instance = this.resolveRunning(input.projectId, input.appId)
    if (!instance) throw new Error(`MiniApp Host is not running for '${input.appId}'`)
    const cancelKey = `${this.key(input.projectId, input.appId)}:${input.invocationId}`
    await instance.readyPromise
    if (this.earlyCancelledRpc.delete(cancelKey)) {
      throw new Error('RPC cancelled')
    }
    if (input.signal?.aborted) throw new Error('RPC aborted')
    return this.trackPendingCall(
      instance,
      instance.pendingRpc,
      input.invocationId,
      { type: 'rpc-abort', invocationId: input.invocationId },
      {
        type: 'rpc-call',
        invocationId: input.invocationId,
        method: input.method,
        params: input.params,
        clientId: input.clientId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      },
      this.rpcTimeoutMs,
      `Mini-app RPC timed out after ${this.rpcTimeoutMs}ms: ${input.method}`,
      `Mini-app RPC aborted: ${input.method}`,
      input.signal,
      input.clientSessionId,
    )
  }

  cancelRpc(projectId: string | null, appId: string, invocationId: string): void {
    const instanceKey = this.key(projectId, appId)
    const instance = this.instances.get(instanceKey)
    if (!instance) return
    const pending = instance.pendingRpc.get(invocationId)
    if (pending) {
      clearTimeout(pending.timer)
      instance.pendingRpc.delete(invocationId)
      pending.reject(new Error('RPC cancelled'))
    } else if (!instance.ready) {
      this.earlyCancelledRpc.add(`${instanceKey}:${invocationId}`)
    }
    sendHostMessage(instance, { type: 'rpc-abort', invocationId })
  }

  async executeTool(
    projectId: string | null,
    appId: string,
    tool: string,
    args: Record<string, unknown>,
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const instance = this.resolveRunning(projectId, appId)
    if (!instance) throw new Error(`MiniApp Host is not running for '${appId}'`)
    await instance.readyPromise
    if (signal?.aborted) throw new Error('Tool call aborted')
    const callId = randomUUID()
    return this.trackPendingCall(
      instance,
      instance.pendingTools,
      callId,
      { type: 'tool-abort', callId },
      { type: 'tool-call', callId, tool, args, ...(sessionId ? { session: { sessionId } } : {}) },
      this.toolTimeoutMs,
      `Mini-app tool timed out after ${this.toolTimeoutMs}ms: ${tool}`,
      `Mini-app tool aborted: ${tool}`,
      signal,
    )
  }

  private trackPendingCall(
    instance: HostInstance,
    map: Map<string, { resolve(value: unknown): void; reject(err: Error): void; timer: ReturnType<typeof setTimeout>; clientSessionId?: string }>,
    id: string,
    abortMessage: Record<string, unknown>,
    callMessage: Record<string, unknown>,
    timeoutMs: number,
    timeoutText: string,
    abortText: string,
    signal?: AbortSignal,
    clientSessionId?: string,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>
      const onAbort = (): void => {
        if (!map.delete(id)) return
        clearTimeout(timer)
        sendHostMessage(instance, abortMessage)
        reject(new Error(abortText))
      }
      const cleanup = (): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => {
        if (!map.delete(id)) return
        cleanup()
        sendHostMessage(instance, abortMessage)
        reject(new Error(timeoutText))
      }, timeoutMs)
      map.set(id, {
        resolve: (value) => { cleanup(); resolve(value) },
        reject: (err) => { cleanup(); reject(err) },
        timer,
        clientSessionId,
      })
      sendHostMessage(instance, callMessage)
    })
  }

  stopHost(projectId: string | null, appId: string, options?: { respawnable?: boolean }): void {
    const instanceKey = this.key(projectId, appId)
    if (!options?.respawnable) this.restartArgs.delete(instanceKey)
    const instance = this.instances.get(instanceKey)
    if (!instance) return
    instance.alive = false
    clearEarlyCancellations(this.earlyCancelledRpc, instanceKey)
    this.instances.delete(instanceKey)
    clearInstanceClients(instance)
    this.stateStore.closePaths(instance)
    if (!instance.ready) instance.rejectReady(new Error(`Mini-app '${appId}' stopped`))
    rejectAllPending(instance.pendingTools, `Mini-app '${appId}' stopped`)
    rejectAllPending(instance.pendingRpc, `Mini-app '${appId}' stopped`)
    if (instance.process.pid === undefined) {
      instance.process.once('spawn', () => terminateHostProcess(instance, this.stopGraceMs))
    } else {
      terminateHostProcess(instance, this.stopGraceMs)
    }
    this.emitHosts()
  }

  restartHost(projectId: string | null, appId: string, args: MiniAppHostStartArgs): MiniAppHostInfo {
    const instanceKey = this.key(projectId, appId)
    if (this.instances.get(instanceKey)?.alive) {
      this.stopHost(projectId, appId, { respawnable: true })
      this.emitLog(args, 'info', 'restarted', true)
    }
    return this.startHost(args)
  }

  stopByAppId(appId: string): void {
    for (const instance of [...this.instances.values()]) {
      if (instance.appId === appId) this.stopHost(instance.projectId, instance.appId)
    }
  }

  stopAll(): void {
    for (const instance of [...this.instances.values()]) {
      this.stopHost(instance.projectId, instance.appId)
    }
  }
}
