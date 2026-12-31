import type Database from 'better-sqlite3'
import type { BotSpec } from '@superone/shared/bot'
import type { BotHomeArtifactRef, BotHomeId, QualifiedSessionRef } from '@superone/shared/bot-home'
import type {
  BotContextInspectResult,
  BotDispatchInput,
  BotDispatchResult,
  BotMessageRoutedEvent,
  BotNamedRuntimeConfig,
  BotProgramRunHandle,
  BotRouterEvent,
  BotRuntimeCapabilityView,
  BotSessionSendInput,
  BotSessionSendResult,
  BotSessionSendTarget,
  BotSessionSettledEvent,
  BotSessionRoleBinding,
  BotUsageSnapshot,
} from '@superone/shared/bot-program'
import type { TaskBudgetController } from '@superone/runtime/bot'
import type { BotHomeService } from './bot-home-service'

export interface BotRouterBotMeta {
  botId: string
  homePath: string
  environmentId: string
  spec: BotSpec
  reviewEnabled: boolean
  paused?: boolean
}

export interface EffectiveBotRuntime {
  runtimeConfigId: string
  runtimeRevision: string
  harnessId: BotSpec['runtime']['harnessId']
  acpAgentId?: string
  providerId?: string
  model?: string
  effort?: string
  options?: BotSpec['runtime']['options']
  serviceTier?: string | null
  permissionMode?: string
  sandboxMode?: string
  permittedDestinations: string[]
}

export interface BotHarnessDispatchInput {
  bot: BotRouterBotMeta
  event: BotRouterEvent
  runtime: EffectiveBotRuntime
  target?: BotSessionSendTarget
  newContext: boolean
  contextMode?: 'auto' | 'all' | 'none'
  contextIds?: string[]
  routedReason?: 'dispatch' | 'handoff'
  invocationId: string
  taskId: string
  privateResult?: boolean
  writerToken?: string
  replyEntryId?: string
  signal: AbortSignal
  onSessionAssigned?: (sessionRef: QualifiedSessionRef) => void
  onHandoffAccepted?: (sessionRef: QualifiedSessionRef) => void
  onDelta: (text: string) => void
  onProgress: (text: string) => void
  onComplete: (result: {
    text?: string
    artifacts?: BotHomeArtifactRef[]
    usage?: Partial<BotUsageSnapshot>
    sessionRef: QualifiedSessionRef
  }) => void
  onError: (message: string) => void
}

export interface BotConsultationInput {
  bot: BotRouterBotMeta
  runtime: EffectiveBotRuntime
  prompt: string
  data?: unknown
  artifacts?: BotHomeArtifactRef[]
  tools?: string[]
  reuseSessionId?: string
  role: 'consultation' | 'review'
  parentRunId: string
  returnDestination: string
  binding: BotSessionRoleBinding
}

export interface BotConsultationResult {
  sessionRef: QualifiedSessionRef
  text: string
  data?: unknown
  artifacts?: BotHomeArtifactRef[]
  usage?: Partial<BotUsageSnapshot>
}

export interface BotHomeRouterDeps {
  db: () => Database.Database
  home: BotHomeService
  resolveBot: (botId: string) => BotRouterBotMeta | null
  routeOnRemote?: (input: {
    bot: BotRouterBotMeta
    event: BotRouterEvent
    runtime: EffectiveBotRuntime
    runtimes: Array<{
      id: string
      harnessId: string
      providerId?: string
      model?: string
      effort?: string
      permissionMode?: string
      sandboxMode?: string
    }>
  }) => Promise<BotProgramRunHandle>
  stopOnRemote?: (input: { bot: BotRouterBotMeta; runId?: string; invocationId?: string; reason?: string }) => Promise<void>
  pollRemoteEvents?: (input: { bot: BotRouterBotMeta; afterSeq?: number; ackSeq?: number }) => Promise<{
    events: Array<{
      eventId?: string
      seq: number
      botId: string
      runId: string
      invocationId?: string
      kind: string
      payload: unknown
    }>
    latestSeq: number
  }>
  dispatchToHarness: (
    input: BotHarnessDispatchInput,
  ) => Promise<{ sessionRef: QualifiedSessionRef; text?: string; usage?: Partial<BotUsageSnapshot>; forkFallbackUsed?: boolean }>
  resolveSessionTarget?: (input: {
    bot: BotRouterBotMeta
    runtime: EffectiveBotRuntime
    target: BotSessionSendTarget
    reason?: 'dispatch' | 'handoff'
  }) => Promise<{ sessionRef: QualifiedSessionRef; forkFallbackUsed?: boolean; created?: boolean; resumed?: boolean }>
  onInterruptSession?: (bot: BotRouterBotMeta, sessionRef: QualifiedSessionRef) => Promise<void>
  onMessageRouted?: (event: BotMessageRoutedEvent) => void
  onDestinationAccepted?: (info: {
    botId: string
    sessionId: string
    targetKind: BotSessionSendTarget['kind']
    general?: boolean
    acceptedAt: string
    isCorrection: boolean
    requestId: string
    entryPosition: number
    dispatched?: boolean
    ownerGeneration: number
  }) => void
  prepareHomePost?: import('./bot-home-publication').PreparePublication
  checkExplicitHostCapability?: (bot: BotRouterBotMeta) => { supported: boolean; reason?: string } | Promise<{ supported: boolean; reason?: string }>
  runConsultation?: (input: BotConsultationInput) => Promise<BotConsultationResult>
  inspectSession?: (botId: string, sessionId?: string) => Promise<BotContextInspectResult | null>
  listPendingContext?: (input: {
    botId: string
    sessionId?: string
    currentInvocationId?: string
    limit?: number
  }) => Array<{ id: string; kind: 'message' | 'effect' | 'interaction'; role?: string; summary: string; position?: number }>
  listHostCapabilities?: (bot: BotRouterBotMeta) => string[]
  layoutSnapshot?: (bot: BotRouterBotMeta) => Promise<unknown>
  layoutAct?: (bot: BotRouterBotMeta, request: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>
  callHostTool?: (bot: BotRouterBotMeta, name: string, args: Record<string, unknown>) => Promise<unknown>
  decisionChoose?: (
    bot: BotRouterBotMeta,
    input: { prompt: string; choices: string[]; context?: string },
  ) => Promise<{ choice: string | null; unresolved: boolean }>
  decisionBoolean?: (
    bot: BotRouterBotMeta,
    input: { prompt: string; context?: string },
  ) => Promise<{ answer: boolean | null; unresolved: boolean }>
  isRuntimeAvailable?: (
    bot: BotRouterBotMeta,
    runtime: EffectiveBotRuntime,
  ) => { available: boolean; reason: BotRuntimeCapabilityView['availabilityReason'] }
  estimateRuntimePricing?: (
    bot: BotRouterBotMeta,
    runtime: EffectiveBotRuntime,
  ) => { pricingKnown: boolean; estimatedCostUsd: number | null }
  executeMessagePipeline?: (input: {
    bot: BotRouterBotMeta
    event: BotRouterEvent
    trustedDirectUser?: boolean
    budget: TaskBudgetController
    onEffect: (durable?: boolean) => void
    onRevision: (revision: string) => void
    sessionsDispatch: (payload: BotDispatchInput, key: string, signal?: AbortSignal) => Promise<BotDispatchResult>
    sessionsSend: (payload: BotSessionSendInput) => Promise<BotSessionSendResult>
    homePost: (payload: unknown) => Promise<unknown>
  }) => Promise<{ stopped: boolean; pipelineError?: boolean; error?: string }>
  onSessionSettled?: (input: {
    botId: string
    sessionId: string
    role: 'home' | 'work'
    status: BotSessionSettledEvent['status']
    summary?: string
  }) => Promise<string | void> | void
  getCurrentHomeSessionId?: (botId: string) => string | null
  onTaskSettled?: (input: {
    botId: string
    homeId: BotHomeId
    taskId: string
    requestId: string
    invocationId: string
    codeRevision: string
    status: 'completed' | 'failed' | 'cancelled'
    usage: BotUsageSnapshot
    requestText?: string
    routeKind?: 'agent_handoff' | 'local_reply' | 'remote' | 'failed'
    runtimeModel?: string
    fallbackFromError?: string
    error?: string
  }) => Promise<void> | void
  remoteConvergenceIntervalMs?: number
}

export function computeRuntimeRevision(
  config: Pick<
    EffectiveBotRuntime,
    'harnessId' | 'providerId' | 'model' | 'effort' | 'options' | 'serviceTier' | 'permissionMode' | 'sandboxMode'
  >,
): string {
  return [
    config.harnessId,
    config.providerId ?? '',
    config.model ?? '',
    config.effort ?? '',
    config.options ? JSON.stringify(config.options) : '',
    config.serviceTier ?? '',
    config.permissionMode ?? '',
    config.sandboxMode ?? '',
  ].join('|')
}

export function resolveEffectiveRuntime(bot: BotRouterBotMeta, runtimeId?: string): EffectiveBotRuntime {
  if (runtimeId && runtimeId !== 'default') {
    const named: BotNamedRuntimeConfig | undefined = bot.spec.runtimes?.find((r) => r.id === runtimeId)
    if (!named) {
      throw Object.assign(new Error(`Runtime config not found: ${runtimeId}`), { code: 'not_found' })
    }
    if (named.enabled === false) {
      throw Object.assign(new Error(`Runtime config '${runtimeId}' is disabled`), { code: 'failed_precondition' })
    }
    const base = {
      harnessId: named.harnessId,
      providerId: named.providerId,
      model: named.model,
      effort: named.effort,
      ...(named.options ? { options: named.options } : {}),
      ...(named.serviceTier !== undefined ? { serviceTier: named.serviceTier } : {}),
      permissionMode: named.permissionMode,
      sandboxMode: named.sandboxMode,
    }
    return {
      runtimeConfigId: named.id,
      runtimeRevision: named.revision ?? computeRuntimeRevision(base),
      ...base,
      permittedDestinations: named.permittedDestinations ?? [bot.environmentId],
    }
  }
  const def = bot.spec.runtime
  const base = {
    harnessId: def.harnessId as BotSpec['runtime']['harnessId'],
    ...(def.acpAgentId ? { acpAgentId: def.acpAgentId } : {}),
    providerId: def.apiProviderId ?? undefined,
    model: def.model,
    effort: def.effort,
    ...(def.options ? { options: def.options } : {}),
    ...(def.serviceTier !== undefined ? { serviceTier: def.serviceTier } : {}),
    permissionMode: def.permissionMode,
    sandboxMode: def.sandboxMode,
  }
  return {
    runtimeConfigId: 'default',
    runtimeRevision: computeRuntimeRevision(base),
    ...base,
    permittedDestinations: [bot.environmentId],
  }
}

export function isSessionCompatibleForReuse(
  binding: BotSessionRoleBinding | null,
  expected: {
    botId: string
    role: BotSessionRoleBinding['role']
    runtime: EffectiveBotRuntime
    accessScope?: string
  },
): boolean {
  if (!binding) return false
  if (binding.botId !== expected.botId) return false
  if (binding.role !== expected.role) return false
  if (binding.harnessId !== expected.runtime.harnessId) return false
  if ((binding.providerId ?? undefined) !== expected.runtime.providerId) return false
  if ((binding.modelId ?? undefined) !== expected.runtime.model) return false
  if ((binding.runtimeConfigId ?? 'default') !== expected.runtime.runtimeConfigId) return false
  if (binding.runtimeRevision && binding.runtimeRevision !== expected.runtime.runtimeRevision) return false
  if (expected.accessScope && binding.accessScope && binding.accessScope !== expected.accessScope) return false
  return true
}
