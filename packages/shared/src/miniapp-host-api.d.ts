export interface SuperOneMiniAppDisposable {
  dispose(): void | Promise<void>
}

export interface SuperOneMiniAppSessionRef {
  readonly sessionId: string
}

export interface SuperOneMiniAppPlatform {
  readonly os: string
  readonly arch: string
}

export interface SuperOneMiniAppEnvironment {
  readonly environmentId: string
  readonly platform: SuperOneMiniAppPlatform
}

export interface SuperOneMiniAppWorkspace {
  readonly projectId: string | null
  readonly rootPath: string
  readonly storagePath: string
}

export interface SuperOneMiniAppToolContext {
  readonly session: SuperOneMiniAppSessionRef
  readonly callId: string
  readonly signal: AbortSignal
}

export interface SuperOneMiniAppTools {
  handle(
    name: string,
    handler: (args: Record<string, unknown>, ctx: SuperOneMiniAppToolContext) => unknown | Promise<unknown>,
  ): SuperOneMiniAppDisposable
}

export interface SuperOneMiniAppState {
  get<T = unknown>(key: string): Promise<T | undefined>
  update(key: string, value: unknown | undefined): Promise<void>
  keys(): Promise<string[]>
}

export interface SuperOneMiniAppRpcContext {
  readonly clientId: string
  readonly sessionId?: string
  readonly signal: AbortSignal
}

export interface SuperOneMiniAppRpc {
  handle<TParams = unknown, TResult = unknown>(
    method: string,
    handler: (params: TParams, ctx: SuperOneMiniAppRpcContext) => TResult | Promise<TResult>,
  ): SuperOneMiniAppDisposable
}

export interface SuperOneMiniAppEvents {
  emit(event: string, payload?: unknown): void
  emitTo(clientId: string, event: string, payload?: unknown): void
}

export interface SuperOneMiniAppClientInfo {
  readonly clientId: string
  readonly sessionId?: string
  readonly surface: 'desktop' | 'mobile'
}

export interface SuperOneMiniAppClients {
  list(): SuperOneMiniAppClientInfo[]
  onConnect(handler: (client: SuperOneMiniAppClientInfo) => void): SuperOneMiniAppDisposable
  onDisconnect(handler: (clientId: string) => void): SuperOneMiniAppDisposable
}

export interface SuperOneMiniAppContext {
  readonly appId: string
  readonly appPath: string
  readonly version: string
  readonly environment: SuperOneMiniAppEnvironment
  readonly workspace: SuperOneMiniAppWorkspace
  readonly globalStoragePath: string
  readonly workspaceState: SuperOneMiniAppState
  readonly globalState: SuperOneMiniAppState
  readonly tools: SuperOneMiniAppTools
  readonly rpc: SuperOneMiniAppRpc
  readonly events: SuperOneMiniAppEvents
  readonly clients: SuperOneMiniAppClients
  readonly subscriptions: SuperOneMiniAppDisposable[]
  setStatus(text: string): void
}

export interface SuperOneMiniAppModule {
  activate(context: SuperOneMiniAppContext): void | Promise<void>
  deactivate?(): void | Promise<void>
}
