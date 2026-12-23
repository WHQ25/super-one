import type {
  AgentEvent,
  CodexPermissionPreset,
  CodexReasoningEffort,
} from '@superone/shared/agent-types'
import {
  CODEX_PERMISSION_PRESETS,
  DEFAULT_CODEX_PERMISSION_PRESET,
  DEFAULT_CODEX_PERMISSION_PROFILE,
} from '@superone/shared/agent-types'
import type { AppServerConnection, AppServerConnectionHandle, CodexProjectAuth } from './app-server-connection'
import type { NotificationDispatcher } from './codex-notification-dispatcher'
import type { CodexPromptPrediction } from '@superone/codex/prompt-prediction'
import type { CodexRateLimitSnapshot } from '@superone/codex'
import type { ForkListenerHandle } from './codex-fork-listener'
import type { CodexRunStreamCallbacks } from './codex-turn'

export interface AppServerUserInputQuestion {
  id: string
  header: string
  question: string
  isOther: boolean
  options: string[]
}

export type CodexApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel'

export type CodexElicitationAction = 'accept' | 'decline' | 'cancel'

export type CodexSteerInput = string | Array<Record<string, unknown>>

export interface CodexElicitationResponse {
  action: CodexElicitationAction
  content: Record<string, unknown> | null
  _meta: { persist?: 'always' } | null
}

export type PendingCodexApprovalResponse =
  | { decision: CodexApprovalDecision }
  | { answers: Record<string, { answers: string[] }> }
  | CodexElicitationResponse

export interface PendingCodexApproval {
  ownerThreadId?: string | null
  ownerSignal?: AbortSignal
  cancel?: () => void
  responseKind: 'decision' | 'user_input' | 'elicitation'
  questions?: AppServerUserInputQuestion[]
  event: AgentEvent
  resolve: (response: PendingCodexApprovalResponse) => void
  reject: (error: Error) => void
}

export interface CodexSession {
  /** SuperOne session id (Session class) — used to scope mini-app MCP tools to this session */
  superoneSessionId: string
  projectPath: string
  model?: string
  modelReasoningEffort?: CodexReasoningEffort
  serviceTier: string | null
  permissionPreset: CodexPermissionPreset
  threadId: string | null
  threadReady: boolean
  effectiveCwd: string | null
  runningController: AbortController | null
  pendingApprovals: Map<string, PendingCodexApproval>
  activeTurnId: string | null
  steerFn: ((input: CodexSteerInput) => Promise<void>) | null
  interruptFn: (() => Promise<void>) | null
  connectionHandle: AppServerConnectionHandle | null
  connectionAuth: CodexProjectAuth | null
  connectionPromise: Promise<AppServerConnectionHandle> | null
  connectionPromiseAuth: CodexProjectAuth | null
  /** In-flight `thread/start` / `thread/resume`; callers on the same connection share it. */
  threadResolution: { connection: AppServerConnection; promise: Promise<string> } | null
  apiProviderId: string | null
  notificationDispatcher: NotificationDispatcher | null
  promptPrediction: CodexPromptPrediction | null
  lastRateLimits?: CodexRateLimitSnapshot | null
  /** Last collaboration mode sent on a turn. An omitted later turn keeps this value. */
  collaborationMode: string | null
  /** Plan mode and custom model providers do not sample a prompt suggestion. */
  promptSampling: boolean
  queueChangedFn: ((threadId: string) => void) | null
  forkListeners: Map<string, ForkListenerHandle>
  forkCallbacks: CodexRunStreamCallbacks | null
  systemPromptAppend?: string
  /**
   * One instruction to hand the next `turn/start` as an `additionalContext`
   * entry (`kind: 'application'`). Cleared once that turn is issued.
   *
   * Deliberately not folded into `systemPromptAppend`: that becomes the thread's
   * `developer_instructions`, which codex renders as `input[0]` — the head of the
   * request — so changing it invalidates the entire cached prefix. An
   * `additionalContext` entry is rendered as a developer-role message sitting just
   * before the user input, i.e. at the tail of the conversation, which leaves the
   * prefix byte-identical to the parent thread's.
   */
  pendingInstruction?: string | null
}

function resolvePermissionPreset(preset?: CodexPermissionPreset): CodexPermissionPreset {
  const resolved = preset ?? DEFAULT_CODEX_PERMISSION_PRESET
  const profile = CODEX_PERMISSION_PRESETS[resolved] ?? DEFAULT_CODEX_PERMISSION_PROFILE
  return profile ? resolved : DEFAULT_CODEX_PERMISSION_PRESET
}

export function createCodexSession(
  superoneSessionId: string,
  projectPath: string,
  model?: string,
  threadId?: string,
  modelReasoningEffort?: CodexReasoningEffort,
  permissionPreset?: CodexPermissionPreset,
  apiProviderId?: string | null,
  systemPromptAppend?: string,
  serviceTier: string | null = null,
): CodexSession {
  return {
    superoneSessionId,
    projectPath,
    model,
    modelReasoningEffort,
    serviceTier,
    permissionPreset: resolvePermissionPreset(permissionPreset),
    threadId: threadId ?? null,
    threadReady: false,
    effectiveCwd: null,
    runningController: null,
    pendingApprovals: new Map<string, PendingCodexApproval>(),
    activeTurnId: null,
    steerFn: null,
    interruptFn: null,
    connectionHandle: null,
    connectionAuth: null,
    connectionPromise: null,
    connectionPromiseAuth: null,
    threadResolution: null,
    apiProviderId: apiProviderId ?? null,
    notificationDispatcher: null,
    promptPrediction: null,
    lastRateLimits: null,
    collaborationMode: null,
    promptSampling: true,
    queueChangedFn: null,
    forkListeners: new Map(),
    forkCallbacks: null,
    systemPromptAppend,
  }
}

/** Reconcile directory settings through thread/resume, preserving conversation history. */
export function resolveCodexSessionCwd(session: CodexSession, projectPath: string, requestedCwd?: string): string {
  const cwd = requestedCwd || session.effectiveCwd || projectPath
  if (session.effectiveCwd && session.effectiveCwd !== cwd) session.threadReady = false
  session.effectiveCwd = cwd
  return cwd
}

export function tearDownForkRuntime(session: CodexSession, reason: string): void {
  session.promptPrediction?.invalidate()
  const dispatcher = session.notificationDispatcher
  const forkListeners = Array.from(session.forkListeners.values())
  session.forkListeners.clear()
  session.forkCallbacks = null
  session.connectionHandle = null
  session.connectionAuth = null
  session.connectionPromise = null
  session.connectionPromiseAuth = null
  session.threadId = null
  session.threadReady = false
  session.effectiveCwd = null
  session.notificationDispatcher = null
  session.promptPrediction = null
  session.lastRateLimits = null
  for (const listener of forkListeners) {
    try { listener.stop(reason) } catch { /* ignore */ }
  }
  if (dispatcher) {
    try { dispatcher.close(reason) } catch { /* ignore */ }
  }
}

export function codexSessionNeedsRebuild(
  existing: CodexSession,
  _requestedModel?: string,
  requestedThreadId?: string,
  _requestedReasoningEffort?: CodexReasoningEffort,
  _requestedPermissionPreset?: CodexPermissionPreset,
): boolean {
  if (requestedThreadId && requestedThreadId !== existing.threadId) return true
  return false
}
