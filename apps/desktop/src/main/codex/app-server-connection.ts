import { redactVoiceText } from '@superone/shared/realtime-voice'
import { CODEX_CLIENT_EXTENSIONS } from '@superone/codex/client-extensions'
import {
  CodexAppServerInitError,
  forceQuitThreadWriter as forceQuitTransportThreadWriter,
  openCodexAppServerTransport,
  type AppServerConnection,
  type AppServerExitInfo,
  type CodexAppServerTransport,
  type CodexTransportEvent,
} from '@superone/codex/app-server-transport'
import { ensureShellPath } from '../shell-path'
import { codexAccountProviderId, isCodexAccountProvider } from '@superone/shared/codex-accounts'
import { codexAccountStore } from './codex-account-store'
import { execFileSync, spawn } from 'child_process'
import { existsSync } from 'fs'
import { createRequire } from 'module'
import { dirname, join } from 'path'
import { managedHarnessPrefix } from '@superone/runtime/harness'
import log from '../logger'
import { resolveHarnessHomeRoot } from '../harness/home'
import { resolveHarnessRuntime } from '../harness/resolve-runtime'
import { resolveDesktopManagedBinary } from '../harness/tarball-installer'
import { trace } from '../agent/event-trace'
import { CODEX_SYSTEM_PROMPT_APPEND } from '../agent/superone-system-prompt'
import { resolveChatService } from '../providers/resolver'
import { resolveCodexChatReasoning, supportsCodexChatReasoning } from '@superone/runtime/llm-proxy/codex-responses/reasoning'
import { ensureCodexProxyUrl, getCodexProxyUrl, localProxyApiKey } from '../providers/llm-proxy-manager'
import { ProcessTitle } from '../process-titles'
import { createCodexConnectionDiagnostics } from './connection-diagnostics'
import { buildSafeEnv, mergeLoopbackNoProxy } from '@superone/runtime/spawn-env'
import {
  CODEX_PERMISSION_PRESETS,
  DEFAULT_CODEX_PERMISSION_PRESET,
  DEFAULT_CODEX_PERMISSION_PROFILE,
} from '@superone/shared/agent-types'
import type {
  CodexApprovalMode,
  CodexApprovalsReviewer,
  CodexAuthMode,
  CodexCollaborationMode,
  CodexPermissionPreset,
  CodexReasoningEffort,
  CodexSandboxMode,
  ModelOption,
  ReasoningEffortOption,
} from '@superone/shared/agent-types'

export {
  JsonRpcError,
  THREAD_WRITER_WAIT_NOTICE_MS,
  isCodexAppServerConnectionError,
  onThreadWriterWait,
} from '@superone/codex/app-server-transport'
export type {
  AppServerConnection,
  AppServerExitInfo,
  AppServerNotification,
  JsonRpcRequestId,
  ThreadWriterWait,
} from '@superone/codex/app-server-transport'

export const APP_SERVER_STDERR_DIAGNOSTIC_MAX_CHARS = 8_000

export const APP_SERVER_OPT_OUT_NOTIFICATIONS: readonly string[] = []

const moduleRequire = createRequire(import.meta.url)
let cachedCodexCliScriptPath: string | null = null

export interface CodexProjectAuth {
  accountId?: string
  mode: CodexAuthMode
  apiKey?: string
}

export interface AppServerConnectionHandle {
  readonly id?: string
  connection: AppServerConnection
  close(): Promise<void>
  getStderr(): string
  onClosed(cb: (info: AppServerExitInfo) => void): () => void
}

/** Return only stderr written after a caller-owned connection snapshot. */
export function readAppServerStderrSince(
  handle: Pick<AppServerConnectionHandle, 'getStderr'>,
  baseline: string,
): string {
  const current = handle.getStderr()
  return (current.startsWith(baseline) ? current.slice(baseline.length) : current).trim()
}

/** Keep startup diagnostics useful without putting an unbounded log in UI errors. */
export function limitAppServerStderrDiagnostic(stderr: string): string {
  const normalized = stderr.trim()
  if (normalized.length <= APP_SERVER_STDERR_DIAGNOSTIC_MAX_CHARS) return normalized
  const marker = '… earlier stderr omitted …\n'
  return `${marker}${normalized.slice(-(APP_SERVER_STDERR_DIAGNOSTIC_MAX_CHARS - marker.length))}`
}

let nextAppServerConnectionId = 0

export interface CodexAppServerModel {
  id: string
  model: string
  displayName: string
  description: string
  isDefault: boolean
  supportedReasoningEfforts: ReasoningEffortOption[]
  defaultReasoningEffort?: CodexReasoningEffort
  multiAgentVersion?: 'disabled' | 'v1' | 'v2' | null
  retirementAt?: number | null
  serviceTiers: Array<{ id: string; name: string; description: string }>
  defaultServiceTier?: string | null
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null
}

export function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function compactRecord(input: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) output[key] = value
  }
  return output
}

/** Force the exiting app-server that holds `threadId` to quit. False when none does. */
export function forceQuitThreadWriter(threadId: string): boolean {
  const found = forceQuitTransportThreadWriter(threadId)
  if (found) log.warn('[codex] force-quitting the previous app-server for thread=%s', threadId)
  return found
}

export function normalizeApiKey(value?: string): string | undefined {
  const key = value?.trim()
  return key ? key : undefined
}

export function resolveApiKey(mode: CodexAuthMode, sessionApiKey?: string): string | undefined {
  if (mode === 'chatgpt') return undefined
  if (mode === 'apiKey') return normalizeApiKey(sessionApiKey) ?? normalizeApiKey(process.env.CODEX_API_KEY)
  return normalizeApiKey(sessionApiKey) ?? normalizeApiKey(process.env.CODEX_API_KEY)
}

export function resolveMode(mode: CodexAuthMode, sessionApiKey?: string): 'chatgpt' | 'apiKey' {
  return resolveApiKey(mode, sessionApiKey) ? 'apiKey' : 'chatgpt'
}

export function resolveCodexPlatformPackage(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  if (platform === 'darwin' && arch === 'x64') return '@openai/codex-darwin-x64'
  if (platform === 'darwin' && arch === 'arm64') return '@openai/codex-darwin-arm64'
  if (platform === 'linux' && arch === 'x64') return '@openai/codex-linux-x64'
  if (platform === 'linux' && arch === 'arm64') return '@openai/codex-linux-arm64'
  if (platform === 'win32' && arch === 'x64') return '@openai/codex-win32-x64'
  if (platform === 'win32' && arch === 'arm64') return '@openai/codex-win32-arm64'
  return null
}

export function hasCodexPlatformPackage(packageName: string): boolean {
  try {
    moduleRequire.resolve(`${packageName}/package.json`)
    return true
  } catch {
    return false
  }
}

export function findSystemCodexCli(): string | null {
  const cmd = process.platform === 'win32' ? 'where' : '/usr/bin/which'
  try {
    const out = execFileSync(cmd, ['codex'], { timeout: 3000, stdio: 'pipe' }).toString()
    const candidate = out.split(/\r?\n/).map((v) => v.trim()).find(Boolean)
    return candidate ?? null
  } catch {
    return null
  }
}

export function resolveCodexCliScriptPath(): string {
  if (cachedCodexCliScriptPath) return cachedCodexCliScriptPath
  let resolved = moduleRequire.resolve('@openai/codex/bin/codex.js')
  resolved = resolved.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  log.info('[codex] Resolved CLI script:', resolved)
  cachedCodexCliScriptPath = resolved
  return cachedCodexCliScriptPath
}

const CODEX_TARGET_TRIPLE_BY_PLATFORM: Record<string, string | undefined> = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'linux-x64': 'x86_64-unknown-linux-musl',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'win32-x64': 'x86_64-pc-windows-msvc',
}

export function resolveCodexTargetTriple(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  return CODEX_TARGET_TRIPLE_BY_PLATFORM[`${platform}-${arch}`] ?? null
}

export interface CodexNativeBinary {
  binaryPath: string
  pathDir: string
}

const cachedCodexNativeBinary = new Map<string, CodexNativeBinary>()

export function resolveCodexNativeBinary(packageName: string): CodexNativeBinary | null {
  const cached = cachedCodexNativeBinary.get(packageName)
  if (cached) return cached
  const target = resolveCodexTargetTriple()
  if (!target) return null
  let pkgJsonPath: string
  try {
    pkgJsonPath = moduleRequire.resolve(`${packageName}/package.json`)
  } catch {
    return null
  }
  const unpacked = pkgJsonPath.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  const pkgRoot = dirname(unpacked)
  const binaryName = process.platform === 'win32' ? 'codex.exe' : 'codex'
  const resolved: CodexNativeBinary = {
    binaryPath: join(pkgRoot, 'vendor', target, 'bin', binaryName),
    pathDir: join(pkgRoot, 'vendor', target, 'codex-path'),
  }
  log.info('[codex] Resolved native binary:', resolved.binaryPath)
  cachedCodexNativeBinary.set(packageName, resolved)
  return resolved
}

/** Absolute path to a managed Codex native binary under ~/.superone/harness, if any. */
export function resolveManagedCodexNativePath(): string | null {
  try {
    const fromEnv = process.env.SUPERONE_CODEX_BINARY?.trim()
    if (fromEnv && existsSync(fromEnv)) return fromEnv
    const prefix = managedHarnessPrefix(resolveHarnessHomeRoot(), 'codex')
    return resolveDesktopManagedBinary('codex', prefix)
  } catch {
    return null
  }
}

function prependPath(env: NodeJS.ProcessEnv, dir: string): NodeJS.ProcessEnv {
  const sep = process.platform === 'win32' ? ';' : ':'
  const existing = env.PATH ?? process.env.PATH ?? ''
  return { ...env, PATH: existing ? `${dir}${sep}${existing}` : dir }
}

export const SUPERONE_CODEX_PROVIDER_ID = 'superone_custom'

export interface CodexProviderOverride {
  id: string
  info: Record<string, unknown>
}

export function makeCodexProviderOverride(name: string, baseUrl: string): CodexProviderOverride {
  return {
    id: SUPERONE_CODEX_PROVIDER_ID,
    info: {
      name: name || 'SuperOne Custom',
      base_url: baseUrl,
      env_key: 'CODEX_API_KEY',
      wire_api: 'responses',
      requires_openai_auth: false,
    },
  }
}

function tomlOverrideValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  return JSON.stringify(String(value))
}

/**
 * Codex rejects any `mcp_servers.*` entry that has neither `command` nor `url`
 * (`invalid transport`). ChatGPT Desktop's `node_repl` is only useful with a
 * GPT subscription + host app; for third-party providers we disable it.
 *
 * Setting only `enabled=false` is not enough when the user has no prior
 * `node_repl` block (new installs / SuperOne-only users): the CLI override
 * becomes a transport-less table and fails both primary and default config
 * load. Supply a stub stdio command so deserialize succeeds; `enabled=false`
 * keeps Codex from actually spawning it.
 */
export function buildNodeReplDisableCliOverrides(): string[] {
  return [
    '-c', 'mcp_servers.node_repl.command="superone-disabled-node-repl"',
    '-c', 'mcp_servers.node_repl.enabled=false',
  ]
}

/**
 * Keep Codex's host-specific Browser and Computer Use capabilities from
 * competing with SuperOne's built-in implementations. Plugin enablement does
 * not honor app-server session overrides, so disable the contributed skills
 * and shadow Computer Use's plugin MCP with a disabled config registration.
 */
export function buildCodexBundledCapabilityIsolationCliOverrides(): string[] {
  return [
    '-c', 'skills.config=[{name="computer-use:computer-use",enabled=false},{name="browser:control-in-app-browser",enabled=false}]',
    '-c', 'mcp_servers.computer-use.command="superone-disabled-computer-use"',
    '-c', 'mcp_servers.computer-use.enabled=false',
  ]
}

export function buildCodexProviderCliOverrides(
  override: CodexProviderOverride | null,
  supportsReasoning = false,
): string[] {
  // GPT subscription / official auth: no custom provider → leave node_repl alone
  // so ChatGPT Desktop's MCP (if present) stays available.
  if (!override) return []
  // Third-party provider: pin custom model_provider and disable desktop-only MCP.
  const args: string[] = [
    '-c', `model_provider=${override.id}`,
    '-c', 'features.remote_plugin=false',
    '-c', 'features.apps=false',
    ...buildNodeReplDisableCliOverrides(),
  ]
  for (const [key, value] of Object.entries(override.info)) {
    if (value === undefined || value === null) continue
    args.push('-c', `model_providers.${override.id}.${key}=${tomlOverrideValue(value)}`)
  }
  if (supportsReasoning) args.push('-c', 'model_supports_reasoning_summaries=true')
  return args
}

export function buildCodexProviderCliOverridesFor(apiProviderId?: string | null): string[] {
  const resolved = resolveChatService('codex', apiProviderId ?? null)
  return buildCodexProviderCliOverrides(
    getCodexProviderOverrideFor(apiProviderId),
    supportsCodexChatReasoning(resolveCodexChatReasoning(resolved?.platformId)),
  )
}

export function getCodexProviderOverrideFor(apiProviderId?: string | null): CodexProviderOverride | null {
  const resolved = resolveChatService('codex', apiProviderId ?? null)
  const baseUrl = resolved?.baseUrl?.trim()
  if (!resolved || !baseUrl) return null
  const proxyUrl = getCodexProxyUrl(apiProviderId ?? null)
  return makeCodexProviderOverride(resolved.brand, proxyUrl ?? baseUrl)
}

export function getCodexProviderOverride(): CodexProviderOverride | null {
  return getCodexProviderOverrideFor(null)
}

const CODEX_TEST_SYSTEM_ENV_ALLOWLIST = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'USERPROFILE', 'PROGRAMDATA', 'COMSPEC']

export function buildCodexProviderTestEnv(apiKey: string, extraEnv: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of CODEX_TEST_SYSTEM_ENV_ALLOWLIST) {
    const v = process.env[key]
    if (v !== undefined) env[key] = v
  }
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
  if (apiKey) env.CODEX_API_KEY = apiKey
  try { Object.assign(env, JSON.parse(extraEnv || '{}')) } catch { /* ignore malformed extra_env */ }
  return env
}

export function buildAppServerEnv(auth: CodexProjectAuth, apiProviderId?: string | null): NodeJS.ProcessEnv {
  const env = buildSafeEnv()
  const accountProvider = auth.accountId ? codexAccountProviderId(auth.accountId) : apiProviderId
  if (isCodexAccountProvider(accountProvider)) return codexAccountStore().environment(accountProvider!, buildCodexAccountEnv())
  if (process.versions.electron) {
    env.ELECTRON_RUN_AS_NODE = '1'
  }
  const resolved = resolveChatService('codex', apiProviderId ?? null)
  if (resolved && resolved.baseUrl.trim()) {
    if (resolved.apiKey) env.CODEX_API_KEY = resolved.apiKey
    else delete env.CODEX_API_KEY
    if (resolved.extraEnv) Object.assign(env, resolved.extraEnv)
    // Chat-only credentials go through the local proxy, which holds the upstream key itself.
    if (resolved.protocol === 'openai-chat') env.CODEX_API_KEY = localProxyApiKey()
    return env
  }
  if (auth.mode === 'chatgpt') {
    delete env.CODEX_API_KEY
    return env
  }
  const apiKey = resolveApiKey(auth.mode, auth.apiKey)
  if (apiKey) env.CODEX_API_KEY = apiKey
  return env
}

/** Official OpenAI account operations must never inherit a custom provider or API key. */
export function buildCodexAccountEnv(): NodeJS.ProcessEnv {
  const env = buildSafeEnv()
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
  delete env.CODEX_API_KEY
  return env
}

export function mapAppServerModel(m: CodexAppServerModel): ModelOption {
  return {
    id: m.model,
    name: m.displayName || m.model,
    description: m.description,
    isDefault: m.isDefault,
    supportedReasoningEfforts: m.supportedReasoningEfforts,
    defaultReasoningEffort: m.defaultReasoningEffort,
    multiAgentVersion: m.multiAgentVersion,
    retirementAt: m.retirementAt,
    serviceTiers: m.serviceTiers,
    defaultServiceTier: m.defaultServiceTier,
  }
}

export function resolvePermissionProfile(
  permissionPreset?: CodexPermissionPreset,
): {
  permissionPreset: CodexPermissionPreset
  approvalPolicy: CodexApprovalMode
  approvalsReviewer: CodexApprovalsReviewer
  sandboxMode: CodexSandboxMode
  networkAccessEnabled: boolean
} {
  const resolvedPreset = permissionPreset ?? DEFAULT_CODEX_PERMISSION_PRESET
  const profile = CODEX_PERMISSION_PRESETS[resolvedPreset] ?? DEFAULT_CODEX_PERMISSION_PROFILE
  return {
    permissionPreset: resolvedPreset,
    approvalPolicy: profile.approvalPolicy,
    approvalsReviewer: profile.approvalsReviewer,
    sandboxMode: profile.sandboxMode,
    networkAccessEnabled: profile.networkAccessEnabled,
  }
}

export function buildCollaborationMode(
  collaborationMode: CodexCollaborationMode | undefined,
  model?: string,
  reasoningEffort?: CodexReasoningEffort,
): Record<string, unknown> | undefined {
  if (!collaborationMode || !model) return undefined
  return {
    mode: collaborationMode,
    settings: {
      model,
      reasoning_effort: reasoningEffort ?? null,
      developer_instructions: CODEX_SYSTEM_PROMPT_APPEND,
    },
  }
}

export async function createAppServerConnection(
  auth: CodexProjectAuth,
  signal?: AbortSignal,
  envOverride?: NodeJS.ProcessEnv,
  cliOverrides?: string[],
  apiProviderId?: string | null,
): Promise<AppServerConnectionHandle> {
  // Pooled connections keep their env, and runtime resolution may `which codex`.
  await ensureShellPath()
  if (signal?.aborted) {
    throw new Error('Codex run interrupted')
  }

  // Hard gate: disabled harness keeps its binary on disk but must not spawn
  // (UI is only a banner — mobile / automation hit this path). Throws
  // HarnessNotReadyError when enabled=false or no runtime is resolvable.
  resolveHarnessRuntime('codex')

  const baseEnv = envOverride ?? buildAppServerEnv(auth, apiProviderId)
  const connectionId = `codex-${process.pid}-${++nextAppServerConnectionId}`
  const diagnostics = createCodexConnectionDiagnostics({
    connectionId, env: baseEnv,
    provider: auth.accountId ? null : resolveChatService('codex', apiProviderId ?? null),
    apiProviderId: auth.accountId ? codexAccountProviderId(auth.accountId) : apiProviderId,
    explicitCliOverrides: cliOverrides !== undefined,
  })
  await diagnostics.request('proxy/ensure', undefined, () => ensureCodexProxyUrl(apiProviderId))
  const overrideArgs = [
    ...(cliOverrides ?? buildCodexProviderCliOverridesFor(apiProviderId)),
    ...(auth.accountId ? codexAccountStore().cliOverrides(codexAccountProviderId(auth.accountId)) : []),
    '-c', 'features.realtime_conversation=true',
    ...buildCodexBundledCapabilityIsolationCliOverrides(),
  ]
  const expectedPackage = resolveCodexPlatformPackage()
  const hasBundledPackage = expectedPackage ? hasCodexPlatformPackage(expectedPackage) : false
  const bundledBinary = hasBundledPackage && expectedPackage ? resolveCodexNativeBinary(expectedPackage) : null
  // Managed install under ~/.superone/harness (on-demand download path).
  const managedBinaryPath = resolveManagedCodexNativePath()
  const managedBinary = managedBinaryPath
    ? {
        binaryPath: managedBinaryPath,
        pathDir: join(dirname(managedBinaryPath), '..', 'codex-path'),
      }
    : null
  const preferredBinary = managedBinary ?? bundledBinary
  const systemCodexCli = !preferredBinary ? findSystemCodexCli() : null
  log.info(
    '[codex] app-server launch conn=%s platform=%s arch=%s mode=%s expectedPackage=%s managedBinary=%s bundledBinary=%s systemCodex=%s',
    connectionId,
    process.platform,
    process.arch,
    auth.mode,
    expectedPackage ?? 'unknown',
    managedBinary?.binaryPath ?? 'none',
    bundledBinary?.binaryPath ?? 'none',
    systemCodexCli ?? 'none',
  )

  if (!preferredBinary && !systemCodexCli) {
    const hint = process.platform === 'darwin'
      ? 'Enable the Codex harness (Settings → Harnesses) or rebuild with: bun install --frozen-lockfile --os=darwin --cpu=*'
      : 'Enable the Codex harness or rebuild dependencies for the current target architecture'
    throw new Error(`Missing Codex runtime package (${expectedPackage ?? 'unknown'}). ${hint}`)
  }

  const spawnExe = preferredBinary?.binaryPath ?? systemCodexCli!
  // Copy so envOverride callers are not mutated; always re-merge loopback so a
  // raw override that skipped buildSafeEnv still bypasses system proxies for MCP.
  const env: Record<string, string> = {}
  const source = preferredBinary ? prependPath(baseEnv, preferredBinary.pathDir) : baseEnv
  for (const key of Object.keys(source)) {
    const v = source[key]
    if (v !== undefined) env[key] = v
  }
  mergeLoopbackNoProxy(env)
  const isDev = process.env.NODE_ENV === 'development'
  const liveStderr = isDev && !!process.env.RUST_LOG
  const observe = (event: CodexTransportEvent): void => {
    switch (event.type) {
      case 'spawned':
        trace('codex.connection', 'launch', {
          connectionId, pid: event.pid, platform: process.platform, arch: process.arch, authMode: auth.mode,
        }, connectionId)
        return
      case 'stderr': {
        diagnostics.stderr(event.chunk)
        const line = liveStderr ? event.chunk.replace(/\s+$/, '') : ''
        if (line) log.info('[codex.stderr] %s', redactVoiceText(line))
        return
      }
      case 'notification':
        diagnostics.notification(event.method, event.params)
        return
      case 'spawn-error':
        log.error('[codex] app-server spawn error:', event.error.message)
        return
      case 'connection-error':
        diagnostics.close()
        return
      case 'writer-wait':
        log.info('[codex] %s waits for the previous app-server to release thread=%s conn=%s', event.method, event.threadId, connectionId)
        return
      case 'exit':
        diagnostics.close()
        log.info('[codex] app-server process exited conn=%s pid=%s code=%s signal=%s', connectionId, event.pid ?? 'unknown', event.info.code, event.info.signal)
        trace('codex.connection', 'exit', { connectionId, pid: event.pid, code: event.info.code, signal: event.info.signal }, connectionId)
        return
      case 'close':
        diagnostics.close()
        log.info('[codex] app-server close requested conn=%s pid=%s', connectionId, event.pid ?? 'unknown')
        trace('codex.connection', 'close', { connectionId, pid: event.pid }, connectionId)
        return
    }
    if (!isDev) return
    switch (event.type) {
      case 'inbound': {
        const msg = event.message
        const method = typeof msg.method === 'string' ? msg.method : null
        const rawId = typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : undefined
        const kind = method
          ? (rawId !== undefined ? 'request' : 'notification')
          : ('error' in msg && msg.error ? 'error' : 'response')
        trace('codex.wire', method ?? `${kind}:${rawId ?? 'unknown'}`, { kind, ...msg }, rawId !== undefined ? String(rawId) : undefined)
        return
      }
      case 'request':
        trace('codex.appserver.request', event.method, { requestId: event.requestId, params: event.params }, String(event.requestId))
        return
      case 'response':
        trace('codex.appserver.response', event.method, event.ok
          ? { requestId: event.requestId, ok: true, result: event.result }
          : { requestId: event.requestId, ok: false, error: event.error }, String(event.requestId))
        return
      case 'respond':
        if (event.error) trace('codex.appserver.respond', 'client_error', { requestId: event.requestId, ...event.error }, String(event.requestId))
        else trace('codex.appserver.respond', 'client_response', { requestId: event.requestId, result: event.result }, String(event.requestId))
        return
      case 'notify':
        trace('codex.appserver.notify', event.method, { params: event.params })
        return
      case 'retry':
        trace('codex.appserver.retry', event.method, { attempt: event.attempt, delay: event.delay }, undefined)
    }
  }

  let transport: CodexAppServerTransport
  try {
    transport = await openCodexAppServerTransport({
      binaryPath: spawnExe,
      args: overrideArgs,
      env,
      spawn: (command, args, options) => spawn(command, args, options),
      shell: process.platform === 'win32' && !!systemCodexCli,
      argv0: ProcessTitle.Codex,
      signal,
      initializeParams: {
        clientInfo: {
          name: 'super-one',
          title: 'Super One',
          version: '0.1.0',
        },
        capabilities: compactRecord({
          experimentalApi: true,
          requiredHumanApproval: true,
          extensions: CODEX_CLIENT_EXTENSIONS,
          optOutNotificationMethods: APP_SERVER_OPT_OUT_NOTIFICATIONS.length > 0
            ? [...APP_SERVER_OPT_OUT_NOTIFICATIONS]
            : undefined,
        }),
      },
      redactStderr: redactVoiceText,
      observe,
      wrapRequest: (method, params, run) => diagnostics.request(method, params, run),
    })
  } catch (error) {
    if (!(error instanceof CodexAppServerInitError)) throw error
    const stderr = error.stderr.trim()
    log.error('[codex] app-server error:', error.message)
    if (stderr.includes('Missing optional dependency')) {
      log.error(
        '[codex] missing optional dependency detected platform=%s arch=%s expectedPackage=%s',
        process.platform,
        process.arch,
        expectedPackage ?? 'unknown',
      )
    }
    if (!stderr) throw error.cause
    log.error('[codex] app-server stderr:', stderr)
    const debugLogPath = String(log.transports.file.getFile().path)
    throw new Error(`${error.message}\n${limitAppServerStderrDiagnostic(stderr)}\nDebug log: ${debugLogPath}`)
  }

  const initResult = transport.initializeResult
  log.info(
    '[codex] app-server initialized conn=%s userAgent=%s codexHome=%s platform=%s/%s',
    connectionId,
    readString(initResult.userAgent) ?? 'unknown',
    readString(initResult.codexHome) ?? 'unknown',
    readString(initResult.platformFamily) ?? 'unknown',
    readString(initResult.platformOs) ?? 'unknown',
  )
  trace('codex.connection', 'initialized', {
    connectionId,
    pid: transport.pid,
    userAgent: readString(initResult.userAgent) ?? 'unknown',
    platformFamily: readString(initResult.platformFamily) ?? 'unknown',
    platformOs: readString(initResult.platformOs) ?? 'unknown',
  }, connectionId)

  return {
    id: connectionId,
    connection: transport.connection,
    close: transport.close,
    getStderr: transport.getStderr,
    onClosed: transport.onClosed,
  }
}
