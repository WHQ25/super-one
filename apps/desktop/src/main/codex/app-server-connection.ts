import { redactVoiceText } from '@superone/shared/realtime-voice'
import { CODEX_CLIENT_EXTENSIONS } from '@superone/codex/client-extensions'
import { CodexUserInputBudget } from '@superone/codex/user-input-budget'
import { invalidateCodexMcpAppsCatalog } from '@superone/codex/mcp-apps-catalog'
import { ensureShellPath } from '../shell-path'
import { codexAccountProviderId, isCodexAccountProvider } from '@superone/shared/codex-accounts'
import { codexAccountStore } from './codex-account-store'
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { createRequire } from 'module'
import { dirname, join } from 'path'
import { createInterface } from 'readline'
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

export const APP_SERVER_RESPONSE_TIMEOUT_MS = 15_000

export const APP_SERVER_THREAD_LIFECYCLE_TIMEOUT_MS = 70_000

const APP_SERVER_SLOW_METHODS = new Set<string>(['thread/start', 'thread/resume', 'plugin/reconcile'])

export function appServerTimeoutForMethod(method: string): number {
  return APP_SERVER_SLOW_METHODS.has(method)
    ? APP_SERVER_THREAD_LIFECYCLE_TIMEOUT_MS
    : APP_SERVER_RESPONSE_TIMEOUT_MS
}

export const APP_SERVER_BACKPRESSURE_CODE = -32001
export const APP_SERVER_BACKPRESSURE_MAX_ATTEMPTS = 3
export const APP_SERVER_BACKPRESSURE_BASE_DELAY_MS = 100
export const APP_SERVER_STDERR_DIAGNOSTIC_MAX_CHARS = 8_000

export const APP_SERVER_IDEMPOTENT_METHODS = new Set<string>([
  'account/read',
  'model/list',
  'permissionProfile/list',
  'experimentalFeature/list',
  'thread/list',
  'thread/read',
  'thread/loaded/list',
  'thread/realtime/listVoices',
  'skills/list',
  'hooks/list',
  'plugin/list',
  'plugin/installed',
  'plugin/reconcile',
  'plugin/read',
  'app/installed',
  'mcpServerStatus/list',
  'config/read',
])

export const APP_SERVER_OPT_OUT_NOTIFICATIONS: readonly string[] = []

export class JsonRpcError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.name = 'JsonRpcError'
    this.code = code
  }
}

export function isCodexAppServerConnectionError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : ''
  if (['EPIPE', 'ECONNRESET', 'ERR_STREAM_WRITE_AFTER_END'].includes(code)) return true
  const message = error instanceof Error ? error.message : String(error)
  return /app-server (?:closed unexpectedly|connection closed|thread\/resume timed out)|broken pipe|write after end|\bEPIPE\b|\bECONNRESET\b/i.test(message)
}

const moduleRequire = createRequire(import.meta.url)
let cachedCodexCliScriptPath: string | null = null

export interface CodexProjectAuth {
  accountId?: string
  mode: CodexAuthMode
  apiKey?: string
}

export type JsonRpcRequestId = string | number

export interface AppServerNotification {
  requestIdRaw?: JsonRpcRequestId
  requestId?: string
  method: string
  params: Record<string, unknown>
}

export interface AppServerConnection {
  request(
    method: string,
    params?: Record<string, unknown>,
    options?: { signal?: AbortSignal, timeoutMs?: number },
  ): Promise<Record<string, unknown>>
  respond(requestId: JsonRpcRequestId, result?: Record<string, unknown>): Promise<void>
  respondError(requestId: JsonRpcRequestId, code: number, message: string): Promise<void>
  /** Pause RPC deadlines only once a native request has a user-facing consumer. */
  beginUserInput?(requestId: JsonRpcRequestId, threadId: unknown): void
  endUserInput?(requestId: JsonRpcRequestId): void
  notify(method: string, params?: Record<string, unknown>): Promise<void>
  nextNotification(): Promise<AppServerNotification>
  pollNotification?(timeoutMs: number): Promise<AppServerNotification | null>
}

export interface AppServerExitInfo {
  code: number | null
  signal: NodeJS.Signals | null
  stderr: string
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

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

export function extractJsonRpcError(raw: unknown): JsonRpcError {
  const rec = asRecord(raw)
  const code = typeof rec?.code === 'number' ? rec.code : 0
  const message = readString(rec?.message) ?? 'Unknown app-server error'
  return new JsonRpcError(code, message)
}

export function extractJsonRpcErrorMessage(raw: unknown): string {
  return extractJsonRpcError(raw).message
}

function jitter(maxMs: number): number {
  return Math.floor(Math.random() * maxMs)
}

function isBackpressureError(err: unknown): boolean {
  return err instanceof JsonRpcError && err.code === APP_SERVER_BACKPRESSURE_CODE
}

const THREAD_OWNING_METHODS = new Set<string>(['thread/start', 'thread/resume', 'thread/fork'])

/** A wait shorter than this is a normal exit (tens of ms) and is not announced. */
export const THREAD_WRITER_WAIT_NOTICE_MS = 1_000

interface ThreadWriterHandoff {
  released: Promise<void>
  /** SIGKILL the exiting app-server. Codex may lose what it had not yet written. */
  forceQuit(): void
}

/**
 * Codex keeps a per-thread writer lock (`$CODEX_HOME/thread-writer-locks/`) until
 * its process exits, and rejects `thread/resume` elsewhere with "already has an
 * active writer". A terminating app-server registers every thread it opened
 * here; a connection resuming one of them waits for that exit. Codex drains
 * in-flight work on SIGTERM (21 s observed), so the user, not a timer, decides
 * whether to cut that short.
 */
const threadWriterHandoffs = new Map<string, ThreadWriterHandoff>()

export interface ThreadWriterWait {
  threadId: string
  waiting: boolean
}

const threadWriterWaitListeners = new Set<(wait: ThreadWriterWait) => void>()

/** Announces a resume blocked on an exiting app-server, and its end. */
export function onThreadWriterWait(listener: (wait: ThreadWriterWait) => void): () => void {
  threadWriterWaitListeners.add(listener)
  return () => { threadWriterWaitListeners.delete(listener) }
}

/** Force the exiting app-server that holds `threadId` to quit. False when none does. */
export function forceQuitThreadWriter(threadId: string): boolean {
  const handoff = threadWriterHandoffs.get(threadId)
  if (!handoff) return false
  log.warn('[codex] force-quitting the previous app-server for thread=%s', threadId)
  handoff.forceQuit()
  return true
}

async function waitForThreadWriter(threadId: string, handoff: ThreadWriterHandoff): Promise<void> {
  const notify = (waiting: boolean) => {
    for (const listener of threadWriterWaitListeners) {
      try { listener({ threadId, waiting }) } catch (err) { log.warn('[codex] thread writer wait listener error:', err) }
    }
  }
  let announced = false
  const timer = setTimeout(() => { announced = true; notify(true) }, THREAD_WRITER_WAIT_NOTICE_MS)
  timer.unref?.()
  try {
    await handoff.released
  } finally {
    clearTimeout(timer)
    if (announced) notify(false)
  }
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

  const spawnArgs = [...overrideArgs, 'app-server', '--listen', 'stdio://']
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
  const child: ChildProcess = spawn(spawnExe, spawnArgs, {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: process.platform === 'win32' && !!systemCodexCli,
    windowsHide: true,
    argv0: ProcessTitle.Codex,
  })
  trace('codex.connection', 'launch', {
    connectionId,
    pid: child.pid ?? null,
    platform: process.platform,
    arch: process.arch,
    authMode: auth.mode,
  }, connectionId)

  const stdout = child.stdout
  const stdin = child.stdin
  if (!stdout || !stdin) {
    child.kill()
    throw new Error('Failed to start Codex app-server')
  }

  const rl = createInterface({ input: stdout })
  const iterator = rl[Symbol.asyncIterator]()
  const stderrChunks: string[] = []
  const liveStderr = process.env.NODE_ENV === 'development' && !!process.env.RUST_LOG
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    stderrChunks.push(redactVoiceText(chunk))
    diagnostics.stderr(chunk)
    if (liveStderr) {
      const line = chunk.replace(/\s+$/, '')
      if (line) log.info('[codex.stderr] %s', redactVoiceText(line))
    }
  })

  const closedListeners = new Set<(info: AppServerExitInfo) => void>()
  let exitInfo: AppServerExitInfo | null = null
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
  const ownedThreadIds = new Set<string>()

  const terminate = (): void => {
    if (exitInfo || child.killed) return
    const handoff: ThreadWriterHandoff = {
      released: exited.finally(() => {
        for (const threadId of ownedThreadIds) {
          if (threadWriterHandoffs.get(threadId) === handoff) threadWriterHandoffs.delete(threadId)
        }
      }),
      forceQuit: () => { if (!exitInfo) child.kill('SIGKILL') },
    }
    for (const threadId of ownedThreadIds) threadWriterHandoffs.set(threadId, handoff)
    child.kill()
  }

  const onAbort = () => terminate()
  signal?.addEventListener('abort', onAbort)

  child.on('exit', (code, sigName) => {
    diagnostics.close()
    exitInfo = { code, signal: sigName, stderr: stderrChunks.join('') }
    log.info('[codex] app-server process exited conn=%s pid=%s code=%s signal=%s', connectionId, child.pid ?? 'unknown', code, sigName)
    trace('codex.connection', 'exit', {
      connectionId,
      pid: child.pid ?? null,
      code,
      signal: sigName,
    }, connectionId)
    for (const cb of closedListeners) {
      try { cb(exitInfo) } catch (err) { log.warn('[codex] onClosed listener error:', err) }
    }
  })

  const readMessage = async (): Promise<Record<string, unknown>> => {
    while (true) {
      const next = await iterator.next()
      if (next.done) {
        throw new Error('Codex app-server closed unexpectedly')
      }
      const line = `${next.value}`.trim()
      if (!line) continue

      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }

      const rec = asRecord(parsed)
      if (rec) return rec
    }
  }

  interface ResponseWaiter {
    resolve: (value: Record<string, unknown>) => void
    reject: (err: Error) => void
    cancelDeadline: () => void
  }

  const responseWaiters = new Map<string, ResponseWaiter>()
  const inputBudget = new CodexUserInputBudget()
  const notificationQueue: AppServerNotification[] = []
  const notificationWaiters: Array<(n: AppServerNotification | null, err?: Error) => void> = []
  let readerError: Error | null = null
  let nextRequestId = 1

  const rejectAllWaiters = (err: Error): void => {
    for (const waiter of responseWaiters.values()) {
      waiter.cancelDeadline()
      waiter.reject(err)
    }
    responseWaiters.clear()
    while (notificationWaiters.length > 0) {
      const waiter = notificationWaiters.shift()
      waiter?.(null, err)
    }
  }

  const setConnectionError = (error: unknown): Error => {
    diagnostics.close()
    const nextError = error instanceof Error ? error : new Error(String(error))
    if (!readerError) readerError = nextError
    rejectAllWaiters(readerError)
    return readerError
  }

  stdin.on('error', (error) => {
    setConnectionError(error)
  })

  const sendMessage = async (payload: Record<string, unknown>): Promise<void> => {
    if (readerError) throw readerError
    if (stdin.destroyed || stdin.writableEnded) {
      throw setConnectionError(new Error('Codex app-server connection closed'))
    }
    await new Promise<void>((resolve, reject) => {
      stdin.write(`${JSON.stringify(payload)}\n`, (error) => {
        if (error) reject(setConnectionError(error))
        else resolve()
      })
    })
  }

  const dispatchNotification = (notif: AppServerNotification): void => {
    if (notif.method.startsWith('mcpServer/') && notif.method.endsWith('/updated')) invalidateCodexMcpAppsCatalog(connection.request)
    diagnostics.notification(notif.method, notif.params)
    const waiter = notificationWaiters.shift()
    if (waiter) waiter(notif)
    else notificationQueue.push(notif)
  }

  child.on('error', (err) => {
    const spawnError = err instanceof Error ? err : new Error(String(err))
    stderrChunks.push(`spawn error: ${spawnError.message}`)
    log.error('[codex] app-server spawn error:', spawnError.message)
    setConnectionError(spawnError)
  })

  void (async () => {
    try {
      while (true) {
        const msg = await readMessage()
        const method = readString(msg.method)
        const rawId = ('id' in msg && (typeof msg.id === 'string' || typeof msg.id === 'number'))
          ? (msg.id as JsonRpcRequestId)
          : undefined

        if (process.env.NODE_ENV === 'development') {
          const kind = method
            ? (rawId !== undefined ? 'request' : 'notification')
            : ('error' in msg && msg.error ? 'error' : 'response')
          trace(
            'codex.wire',
            method ?? `${kind}:${rawId ?? 'unknown'}`,
            { kind, ...msg },
            rawId !== undefined ? String(rawId) : undefined,
          )
        }

        if (method) {
          if (rawId !== undefined && method === 'mcpServer/elicitation/request') inputBudget.begin(rawId, asRecord(msg.params)?.threadId)
          if (method === 'serverRequest/resolved') {
            const requestId = asRecord(msg.params)?.requestId
            if (typeof requestId === 'string' || typeof requestId === 'number') inputBudget.end(requestId, asRecord(msg.params)?.threadId)
          }
          dispatchNotification({
            requestIdRaw: rawId,
            requestId: rawId !== undefined ? String(rawId) : undefined,
            method,
            params: asRecord(msg.params) ?? {},
          })
          continue
        }

        if (rawId === undefined) continue
        const key = String(rawId)
        const waiter = responseWaiters.get(key)
        if (!waiter) continue
        responseWaiters.delete(key)
        waiter.cancelDeadline()
        if ('error' in msg && msg.error) {
          waiter.reject(extractJsonRpcError(msg.error))
        } else {
          waiter.resolve(asRecord(msg.result) ?? {})
        }
      }
    } catch (err) {
      setConnectionError(err)
    }
  })()

  const cancelThreadSample = (requestId: number): void => {
    void sendMessage({ method: 'thread/sample/cancel', params: { requestId } }).catch(() => {})
  }

  const waitForResponse = (
    id: number,
    label: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> => {
    if (readerError) return Promise.reject(readerError)
    if (signal?.aborted) {
      if (label === 'thread/sample') cancelThreadSample(id)
      return Promise.reject(new Error('Codex request interrupted'))
    }
    const key = String(id)
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const waiter = responseWaiters.get(key)
        if (!waiter) return
        responseWaiters.delete(key)
        waiter.cancelDeadline()
        signal?.removeEventListener('abort', onAbort)
        if (label === 'thread/sample') cancelThreadSample(id)
        waiter.reject(new Error('Codex request interrupted'))
      }
      const cancelDeadline = inputBudget.deadline(timeoutMs, () => {
        const waiter = responseWaiters.get(key)
        if (!waiter) return
        responseWaiters.delete(key)
        waiter.cancelDeadline()
        signal?.removeEventListener('abort', onAbort)
        if (label === 'thread/sample') cancelThreadSample(id)
        waiter.reject(new Error(`Codex app-server ${label} timed out after ${timeoutMs}ms`))
      })
      responseWaiters.set(key, {
        resolve: value => {
          signal?.removeEventListener('abort', onAbort)
          resolve(value)
        },
        reject: err => {
          signal?.removeEventListener('abort', onAbort)
          reject(err)
        },
        cancelDeadline,
      })
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) onAbort()
      }
    })
  }

  const isDev = process.env.NODE_ENV === 'development'

  const sendOnce = (
    method: string,
    params?: Record<string, unknown>,
    options?: { signal?: AbortSignal, timeoutMs?: number },
  ): Promise<Record<string, unknown>> => diagnostics.request(method, params, async () => {
    if (options?.signal?.aborted) throw new Error('Codex request interrupted')
    const requestId = nextRequestId
    nextRequestId += 1
    if (isDev) trace('codex.appserver.request', method, { requestId, params }, String(requestId))
    await sendMessage(compactRecord({ id: requestId, method, params }))
    try {
      const result = await waitForResponse(
        requestId,
        method,
        options?.timeoutMs ?? appServerTimeoutForMethod(method),
        options?.signal,
      )
      if (isDev) trace('codex.appserver.response', method, { requestId, ok: true, result }, String(requestId))
      return result
    } catch (err) {
      if (isDev) trace('codex.appserver.response', method, { requestId, ok: false, error: (err as Error).message }, String(requestId))
      throw err
    }
  })

  const connection: AppServerConnection = {
    request: async (method, params, options) => {
      if (method === 'config/mcpServer/reload') invalidateCodexMcpAppsCatalog(connection.request)
      if (THREAD_OWNING_METHODS.has(method)) {
        const requestedThreadId = readString(params?.threadId)
        const handoff = requestedThreadId ? threadWriterHandoffs.get(requestedThreadId) : undefined
        if (requestedThreadId && handoff) {
          log.info('[codex] %s waits for the previous app-server to release thread=%s conn=%s', method, requestedThreadId, connectionId)
          await waitForThreadWriter(requestedThreadId, handoff)
        }
        // A resume that times out here may still take the writer in Codex; an
        // explicit refusal did not.
        const claimed = method === 'thread/resume' && requestedThreadId && !ownedThreadIds.has(requestedThreadId)
          ? requestedThreadId
          : null
        if (claimed) ownedThreadIds.add(claimed)
        try {
          const result = await sendOnce(method, params, options)
          const openedThreadId = readString(asRecord(result.thread)?.id)
          if (openedThreadId) ownedThreadIds.add(openedThreadId)
          return result
        } catch (err) {
          if (claimed && err instanceof JsonRpcError) ownedThreadIds.delete(claimed)
          throw err
        }
      }
      if (!APP_SERVER_IDEMPOTENT_METHODS.has(method)) {
        return sendOnce(method, params, options)
      }
      let lastError: unknown
      for (let attempt = 0; attempt < APP_SERVER_BACKPRESSURE_MAX_ATTEMPTS; attempt += 1) {
        try {
          return await sendOnce(method, params, options)
        } catch (err) {
          lastError = err
          if (!isBackpressureError(err) || attempt === APP_SERVER_BACKPRESSURE_MAX_ATTEMPTS - 1) throw err
          const delay = APP_SERVER_BACKPRESSURE_BASE_DELAY_MS * 3 ** attempt + jitter(50)
          if (isDev) trace('codex.appserver.retry', method, { attempt: attempt + 1, delay }, undefined)
          await new Promise<void>((resolve) => setTimeout(resolve, delay))
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError))
    },

    beginUserInput: (requestId, threadId) => inputBudget.begin(requestId, threadId),
    endUserInput: requestId => inputBudget.end(requestId),

    respond: async (requestId, result) => {
      if (isDev) trace('codex.appserver.respond', 'client_response', { requestId, result }, String(requestId))
      try { await sendMessage(compactRecord({ id: requestId, result: result ?? {} })) }
      finally { inputBudget.end(requestId) }
    },

    respondError: async (requestId, code, message) => {
      if (isDev) {
        trace('codex.appserver.respond', 'client_error', { requestId, code, message }, String(requestId))
      }
      try { await sendMessage({ id: requestId, error: { code, message } }) }
      finally { inputBudget.end(requestId) }
    },

    notify: async (method, params) => {
      if (isDev) trace('codex.appserver.notify', method, { params })
      await sendMessage(compactRecord({ method, params }))
    },

    nextNotification: async () => {
      const queued = notificationQueue.shift()
      if (queued) return queued
      if (readerError) throw readerError
      return new Promise<AppServerNotification>((resolve, reject) => {
        notificationWaiters.push((notif, err) => {
          if (err) reject(err)
          else if (notif) resolve(notif)
          else reject(new Error('Codex app-server connection closed'))
        })
      })
    },

    pollNotification: async (timeoutMs) => {
      const queued = notificationQueue.shift()
      if (queued) return queued
      if (readerError) throw readerError
      return new Promise<AppServerNotification | null>((resolve, reject) => {
        let settled = false
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          const idx = notificationWaiters.indexOf(waiter)
          if (idx >= 0) notificationWaiters.splice(idx, 1)
          resolve(null)
        }, Math.max(0, timeoutMs))
        const waiter: (n: AppServerNotification | null, err?: Error) => void = (notif, err) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (err) reject(err)
          else resolve(notif)
        }
        notificationWaiters.push(waiter)
      })
    },
  }

  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    diagnostics.close()
    log.info('[codex] app-server close requested conn=%s pid=%s', connectionId, child.pid ?? 'unknown')
    trace('codex.connection', 'close', { connectionId, pid: child.pid ?? null }, connectionId)
    signal?.removeEventListener('abort', onAbort)
    rl.close()
    try {
      stdin.end()
    } catch {
      // ignore
    }
    terminate()
  }

  try {
    const initResult = await connection.request('initialize', {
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
    })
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
      pid: child.pid ?? null,
      userAgent: readString(initResult.userAgent) ?? 'unknown',
      platformFamily: readString(initResult.platformFamily) ?? 'unknown',
      platformOs: readString(initResult.platformOs) ?? 'unknown',
    }, connectionId)
    await connection.notify('initialized')
  } catch (error) {
    const stderr = stderrChunks.join('').trim()
    log.error('[codex] app-server error:', error instanceof Error ? error.message : String(error))
    if (stderr.includes('Missing optional dependency')) {
      log.error(
        '[codex] missing optional dependency detected platform=%s arch=%s expectedPackage=%s',
        process.platform,
        process.arch,
        expectedPackage ?? 'unknown',
      )
    }
    if (stderr) log.error('[codex] app-server stderr:', stderr)
    await close()
    if (stderr) {
      const message = error instanceof Error ? error.message : String(error)
      const debugLogPath = String(log.transports.file.getFile().path)
      throw new Error(`${message}\n${limitAppServerStderrDiagnostic(stderr)}\nDebug log: ${debugLogPath}`)
    }
    throw error
  }

  return {
    id: connectionId,
    connection,
    close,
    getStderr: () => stderrChunks.join(''),
    onClosed: (cb) => {
      closedListeners.add(cb)
      if (exitInfo) {
        try { cb(exitInfo) } catch (err) { log.warn('[codex] onClosed replay error:', err) }
      }
      return () => { closedListeners.delete(cb) }
    },
  }
}
