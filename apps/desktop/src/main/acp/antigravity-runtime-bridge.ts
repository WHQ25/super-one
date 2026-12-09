import {
  methods,
  type ActiveSession,
  type ClientConnection,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
} from '@agentclientprotocol/sdk'
import { resumeAcpSession } from '@superone/acp/session-resume'
import type { PermissionMode } from '@superone/shared/agent-types'
import { ANTIGRAVITY_AUTH_REQUIRED } from '@superone/shared/antigravity-auth'
import { resolveDesktopAntigravityLaunch } from '../harness/antigravity-launch'
import { assertExternalCliCompatible } from '../harness/resolve-runtime'
import { getSuperoneMcpStdioConfig } from '../mcp/superone-mcp-stdio-state'
import type { SpawnAcpProcessOptions } from './acp-process'
import {
  ensureAntigravityGlobalSuperoneMcpConfig,
  extractSuperoneSessionEnv,
} from './antigravity-mcp-config'
import type {
  AcpAskUserQuestionGate,
  AcpPermissionGate,
  AcpRuntimeLaunchConfig,
} from './acp-runtime'
import type { ResolvedAcpLaunch } from './agent-catalog'
import { prepareAntigravityLaunch } from '@superone/acp/antigravity-launch'
import { antigravityAccountStore, isAccountAuthSatisfied } from '@superone/acp/antigravity-profile'
import {
  antigravityPermissionDisposition,
  antigravityPermissionMode,
  antigravitySessionMeta,
  extractAntigravityElicitationQuestion,
  extractAntigravityUserInputQuestion,
  isAntigravityUserInputRequest,
  makeAntigravityElicitationResponse,
  makeAntigravityUserInputResponse,
  selectAntigravityAutoApprovedOptionId,
  type AntigravityElicitationCreateResult,
} from '@superone/acp/antigravity-protocol'
import {
  extractAntigravityApiRetryEvent,
  isAntigravityCancelledChunk,
} from '@superone/shared/antigravity-chunks'
import {
  extractAntigravityPromptResponseUsage,
  extractAntigravityWireTurnUsage,
  type AntigravityWireTurnUsage,
} from '@superone/acp/antigravity-db-usage'
import { decideAcpPermission } from './acp-permission-preapprove'
import {
  advanceAntigravityThinkingStepAfterTools,
  closeAntigravityThinkingStep,
  finalizeAntigravityTurnThinking,
  openAntigravityThinkingStep,
  stampAntigravityThoughtDeltas,
  syncAntigravityTurnFromDb,
  type AntigravityTurnThinkingScope,
} from '@superone/acp/antigravity-turn-thinking'

export {
  advanceAntigravityThinkingStepAfterTools,
  antigravitySessionMeta,
  closeAntigravityThinkingStep,
  extractAntigravityApiRetryEvent,
  extractAntigravityPromptResponseUsage,
  extractAntigravityWireTurnUsage,
  finalizeAntigravityTurnThinking,
  isAntigravityCancelledChunk,
  openAntigravityThinkingStep,
  stampAntigravityThoughtDeltas,
  syncAntigravityTurnFromDb,
  type AntigravityTurnThinkingScope,
  type AntigravityWireTurnUsage,
}

const interactiveAuthPromptListeners = new Set<() => void>()

function notifyInteractiveAuthPrompt(): void {
  for (const listener of [...interactiveAuthPromptListeners]) {
    listener()
  }
}

export interface AntigravityProcessLaunchOptions extends SpawnAcpProcessOptions {
  globalSuperoneMcpReady?: boolean
}

export async function prepareAntigravityProcessLaunch(
  launch: ResolvedAcpLaunch,
  rawLaunch: AcpRuntimeLaunchConfig,
  permissionMode?: PermissionMode | null,
  superoneSessionId?: string,
): Promise<AntigravityProcessLaunchOptions> {
  const resolved = resolveDesktopAntigravityLaunch(rawLaunch)
  if (!resolved) {
    throw new Error('Antigravity runtime not found. Check Settings → Harnesses → Antigravity.')
  }
  assertExternalCliCompatible('acp-antigravity', resolved.command)
  const prepared = prepareAntigravityLaunch({
    args: resolved.args,
    env: launch.env,
    accountId: rawLaunch.accountId,
    permissionMode,
    onAuthPrompt: notifyInteractiveAuthPrompt,
  })
  launch.command = resolved.command
  launch.args = prepared.args
  launch.env = prepared.env
  let globalSuperoneMcpReady = false
  if (superoneSessionId) {
    const stdioConfig = getSuperoneMcpStdioConfig(superoneSessionId)
    if (
      stdioConfig &&
      ensureAntigravityGlobalSuperoneMcpConfig(stdioConfig, undefined, undefined, prepared.geminiDir)
    ) {
      launch.env = { ...launch.env, ...extractSuperoneSessionEnv(stdioConfig) }
      globalSuperoneMcpReady = true
    }
  }
  return { ...prepared.spawnOptions, globalSuperoneMcpReady }
}

export async function handleAntigravityPermissionRequest(
  params: RequestPermissionRequest,
  permissionGate: AcpPermissionGate,
  askUserQuestion?: AcpAskUserQuestionGate,
  permissionMode?: PermissionMode | null,
): Promise<RequestPermissionResponse> {
  if (isAntigravityUserInputRequest(params)) {
    const question = extractAntigravityUserInputQuestion(params)
    if (!question || !askUserQuestion) {
      return { outcome: { outcome: 'cancelled' } }
    }
    const answer = await askUserQuestion.request(question)
    return makeAntigravityUserInputResponse(params, answer)
  }
  const hostDecision = decideAcpPermission(params)
  if (hostDecision.kind !== 'prompt') {
    return permissionGate.request(params)
  }
  if (antigravityPermissionDisposition(permissionMode, params) === 'allow') {
    const optionId = selectAntigravityAutoApprovedOptionId(params)
    if (optionId) {
      return { outcome: { outcome: 'selected', optionId } }
    }
  }
  return permissionGate.request(params)
}

export async function handleAntigravityElicitationCreate(
  rawParams: unknown,
  askUserQuestion?: AcpAskUserQuestionGate,
): Promise<AntigravityElicitationCreateResult> {
  const question = extractAntigravityElicitationQuestion(rawParams)
  if (!question || !askUserQuestion) {
    return makeAntigravityElicitationResponse(rawParams, { outcome: 'cancelled' })
  }
  const answer = await askUserQuestion.request(question)
  return makeAntigravityElicitationResponse(rawParams, answer)
}

export async function authenticateAntigravityRuntime(
  connection: ClientConnection,
  accountId?: string | null,
  customHome?: string,
): Promise<void> {
  const store = antigravityAccountStore(customHome)
  const account = store.get(accountId)
  if (
    (account.authMethod === 'gemini-api-key' || account.authMethod === 'agent-platform') &&
    !isAccountAuthSatisfied(account, customHome)
  ) {
    throw new Error(ANTIGRAVITY_AUTH_REQUIRED)
  }
  if (account.authMethod === 'oauth-business' && (!account.gcpProject || !account.gcpLocation)) {
    throw new Error(ANTIGRAVITY_AUTH_REQUIRED)
  }

  let abortPrompt: (() => void) | null = null
  const promptAbort = new Promise<never>((_, reject) => {
    abortPrompt = () => reject(new Error(ANTIGRAVITY_AUTH_REQUIRED))
    interactiveAuthPromptListeners.add(abortPrompt)
  })

  try {
    await Promise.race([
      connection.agent.request(methods.agent.authenticate, {
        methodId: account.authMethod,
      }),
      promptAbort,
    ])
    if (
      (account.authMethod === 'oauth-personal' || account.authMethod === 'oauth-business') &&
      !account.oauthSignedIn
    ) {
      try {
        store.configure({
          accountId: account.id,
          authMethod: account.authMethod,
          oauthSignedIn: true,
        })
      } catch {
        void 0
      }
    }
  } catch (err) {
    if (
      (account.authMethod === 'oauth-personal' || account.authMethod === 'oauth-business') &&
      account.oauthSignedIn
    ) {
      try {
        store.configure({
          accountId: account.id,
          authMethod: account.authMethod,
          oauthSignedIn: false,
        })
      } catch {
        void 0
      }
    }
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(
      msg.startsWith(ANTIGRAVITY_AUTH_REQUIRED) ? msg : `${ANTIGRAVITY_AUTH_REQUIRED}: ${msg}`,
    )
  } finally {
    if (abortPrompt) interactiveAuthPromptListeners.delete(abortPrompt)
  }
}

export function resumeAntigravitySession(
  connection: ClientConnection,
  resumeId: string,
  cwd: string,
  mcpServers: unknown[],
  permissionMode?: PermissionMode | null,
  systemPromptAppend?: string | null,
  additionalDirectories?: readonly string[],
): Promise<ActiveSession> {
  return resumeAcpSession(connection, resumeId, {
    cwd,
    mcpServers,
    ...(additionalDirectories && additionalDirectories.length > 0
      ? { additionalDirectories: [...additionalDirectories] }
      : {}),
    _meta: antigravitySessionMeta(permissionMode, systemPromptAppend),
  })
}

export async function applyAntigravityPermissionMode(
  connection: ClientConnection,
  sessionId: string,
  mode: PermissionMode | undefined | null,
): Promise<void> {
  const modeId = antigravityPermissionMode(mode)
  try {
    await connection.agent.request(methods.agent.session.setMode, {
      sessionId,
      modeId,
    })
  } catch (err) {
    if (modeId === 'default') throw err
    await connection.agent.request(methods.agent.session.setMode, {
      sessionId,
      modeId: 'default',
    })
  }
}
