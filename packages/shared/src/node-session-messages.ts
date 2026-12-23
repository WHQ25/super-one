import type {
  AskUserQuestionRequest,
  CodexReasoningEffort,
  ConfigConfirmPayload,
  EffortLevel,
  PermissionMode,
  SandboxMode,
  PermissionRequest,
  PlanApprovalRequest,
  SessionAgentRequestPayload,
  SessionCleanupConfirmPayload,
  UserQuestion,
} from './agent-types'
import { asQuestionPreviewFormat } from './ask-user-question'
import { resolveLegacyHarnessId } from './harness/acp-brand'

export type NodeTranscriptBlock = {
  id?: string
  role?: string
  text?: string
  createdAt?: number
}

export type NodePendingInteraction = Pick<PermissionRequest, 'decisionReason' | 'blockedPath' | 'requiresHumanApproval' | 'schemaForm' | 'elicitationForm' | 'subtitle' | 'riskLevel' | 'supportsAlwaysPersist' | 'inputRequest' | 'permissionDetails' | 'serverLabel' | 'elicitationUrl' | 'elicitationId' | 'elicitationAcceptOnOpen' | 'automationConfirm'> & {
  interactionId: string
  kind?: 'permission' | 'question' | 'plan' | 'session_agents_confirm' | 'session_cleanup_confirm' | 'config_confirm'
  toolName?: string
  toolUseId?: string
  input?: Record<string, unknown>
  createdAt?: number
  requestKind?: string
  message?: string
  serverName?: string
  allowAlwaysAllow?: boolean
  sessionAgentsConfirm?: {
    launches?: unknown[]
    profiles?: unknown[]
  }
  /** Permanent-delete confirm when kind === 'session_cleanup_confirm'. */
  sessionCleanupConfirm?: SessionCleanupConfirmPayload
  configConfirm?: ConfigConfirmPayload
}

export type NodeSessionSnapshot = {
  sessionId?: string
  title?: string | null
  status?: string
  harnessId?: string
  providerId?: string
  acpAgentId?: string | null
  model?: string | null
  effort?: EffortLevel | CodexReasoningEffort | null
  permissionMode?: PermissionMode | null
  sandboxMode?: SandboxMode | null
  apiProviderId?: string | null
  cwd?: string | null
  transcript?: NodeTranscriptBlock[]
  pendingInteraction?: NodePendingInteraction | null
  /** Open `composer_request` forms; they never occupy `pendingInteraction`. */
  pendingInputRequests?: NodePendingInteraction[]
  updatedAt?: number
  /**
   * Prefixed harness resume token from SessionRuntime
   * (`claude-session:…` / `thread:…` / …). Used to surface bare
   * `providerSessionId` for sidebar Copy Session ID.
   */
  providerResume?: string | null
  /** Bare harness session id when the node already strips the resume prefix. */
  providerSessionId?: string | null
  /** The node's own user took the session back; reconnect re-acquires with `reclaim`. */
  controlReleased?: boolean
  /** Who else drives the session on the node now (desktop nodes); Take over re-acquires with `reclaim`. */
  controlHolder?: import('./environment').SessionControlHolder
  /** Spawn parent on this host, when session.list / session.get includes it. */
  parentSessionId?: string | null
  continuedFrom?: string | null
  continuedIn?: string | null
}

/** Map node pending permission into desktop PermissionRequest for the prompt UI. */
export function nodePendingToPermissionRequest(
  pending: NodePendingInteraction | null | undefined,
): PermissionRequest | null {
  if (!pending?.interactionId) return null
  // Multi-launch agent collaboration confirm (session_collab_request).
  if (pending.kind === 'session_agents_confirm') {
    const confirm = pending.sessionAgentsConfirm
    const payload: SessionAgentRequestPayload = {
      launches: Array.isArray(confirm?.launches)
        ? (confirm!.launches as SessionAgentRequestPayload['launches'])
        : [],
      profiles: Array.isArray(confirm?.profiles)
        ? (confirm!.profiles as SessionAgentRequestPayload['profiles'])
        : [],
    }
    return {
      requestId: pending.interactionId,
      lifetime: 'session',
      toolName: pending.toolName || 'session_collab_request',
      toolUseId: pending.toolUseId ?? pending.interactionId,
      input: pending.input && typeof pending.input === 'object' ? pending.input : {},
      allowAlwaysAllow: false,
      requestKind: 'session_agents_confirm',
      serverName: pending.serverName || 'superone',
      message:
        pending.message || 'Allow this agent to start the following sessions?',
      sessionAgentsConfirm: payload,
    }
  }
  if (pending.kind === 'session_cleanup_confirm') {
    const sessions = Array.isArray(pending.sessionCleanupConfirm?.sessions)
      ? pending.sessionCleanupConfirm.sessions
      : []
    return {
      requestId: pending.interactionId,
      lifetime: 'session',
      toolName: pending.toolName || 'mcp__superone__session_cleanup',
      toolUseId: pending.toolUseId ?? pending.interactionId,
      input: pending.input && typeof pending.input === 'object' ? pending.input : {},
      allowAlwaysAllow: false,
      requestKind: 'session_cleanup_confirm',
      serverName: pending.serverName || 'superone',
      message: pending.message || 'Delete these sessions permanently?',
      sessionCleanupConfirm: { sessions },
    }
  }
  if (pending.kind === 'config_confirm' && pending.configConfirm) {
    return {
      requestId: pending.interactionId,
      lifetime: 'session',
      toolName: pending.toolName || 'mcp__superone__config_apply',
      toolUseId: pending.toolUseId ?? pending.interactionId,
      input: pending.input && typeof pending.input === 'object' ? pending.input : {},
      allowAlwaysAllow: false,
      requiresHumanApproval: true,
      requestKind: 'config_confirm',
      serverName: pending.serverName || 'superone',
      message: pending.message || 'Confirm changes',
      configConfirm: pending.configConfirm,
    }
  }
  // Permission UI only — question/plan use dedicated mappers below.
  if (pending.kind && pending.kind !== 'permission') return null
  if (pending.requestKind === 'automation_confirm' && pending.automationConfirm) {
    return {
      requestId: pending.interactionId,
      lifetime: 'session',
      toolName: pending.toolName || 'mcp__superone__automation_apply',
      toolUseId: pending.toolUseId ?? pending.interactionId,
      input: pending.input && typeof pending.input === 'object' ? pending.input : {},
      allowAlwaysAllow: false,
      requestKind: 'automation_confirm',
      serverName: pending.serverName || 'superone',
      ...(pending.message ? { message: pending.message } : {}),
      ...(pending.subtitle ? { subtitle: pending.subtitle } : {}),
      ...(pending.riskLevel ? { riskLevel: pending.riskLevel } : {}),
      ...(pending.decisionReason ? { decisionReason: pending.decisionReason } : {}),
      automationConfirm: pending.automationConfirm,
    }
  }
  if (pending.requestKind === 'input_request') {
    if (!pending.inputRequest || !pending.schemaForm) return null
    return {
      requestId: pending.interactionId,
      lifetime: 'session',
      toolName: pending.toolName || 'composer_request',
      toolUseId: pending.toolUseId ?? pending.interactionId,
      input: {},
      allowAlwaysAllow: false,
      requestKind: 'input_request',
      serverName: pending.serverName || 'superone',
      message: pending.message || pending.inputRequest.title,
      schemaForm: pending.schemaForm,
      inputRequest: pending.inputRequest,
    }
  }
  const input = pending.input && typeof pending.input === 'object' ? pending.input : {}
  // Grok's node host carries the URL fields in `input`; others set them on the interaction.
  const elicitationUrl = pending.elicitationUrl ?? (typeof input.elicitationUrl === 'string' ? input.elicitationUrl : undefined)
  const elicitationId = pending.elicitationId ?? (typeof input.elicitationId === 'string' ? input.elicitationId : undefined)
  const schemaForm = pending.schemaForm ?? (input.schemaForm && typeof input.schemaForm === 'object'
    ? input.schemaForm as PermissionRequest['schemaForm']
    : undefined)
  const requestKind = pending.requestKind === 'mcp_elicitation' || pending.requestKind === 'mesh_confirmation'
    ? pending.requestKind
    : undefined
  return {
    requestId: pending.interactionId,
    lifetime: 'session',
    toolName: pending.toolName || 'tool',
    toolUseId: pending.toolUseId,
    input,
    ...(pending.decisionReason ? { decisionReason: pending.decisionReason } : {}),
    ...(pending.blockedPath ? { blockedPath: pending.blockedPath } : {}),
    ...(pending.requiresHumanApproval ? { requiresHumanApproval: true } : {}),
    allowAlwaysAllow: pending.requiresHumanApproval ? false : requestKind === 'mcp_elicitation' ? !schemaForm && pending.allowAlwaysAllow === true : pending.allowAlwaysAllow !== false,
    ...(requestKind ? { requestKind } : {}),
    ...(pending.message ? { message: pending.message } : {}),
    ...(pending.permissionDetails ? { permissionDetails: pending.permissionDetails } : {}),
    ...(pending.serverName ? { serverName: pending.serverName } : {}),
    ...(pending.serverLabel ? { serverLabel: pending.serverLabel } : {}),
    ...(elicitationUrl ? { elicitationUrl, subtitle: elicitationUrl } : {}),
    ...(elicitationId ? { elicitationId } : {}),
    ...(elicitationUrl && pending.elicitationAcceptOnOpen ? { elicitationAcceptOnOpen: true } : {}),
    ...(schemaForm ? { schemaForm } : {}),
    ...(pending.elicitationForm ? { elicitationForm: pending.elicitationForm } : {}),
    ...(pending.subtitle ? { subtitle: pending.subtitle } : {}),
    ...(pending.riskLevel ? { riskLevel: pending.riskLevel } : {}),
    ...(pending.supportsAlwaysPersist !== undefined ? { supportsAlwaysPersist: pending.supportsAlwaysPersist } : {}),
  }
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

/**
 * Parse an AskUserQuestion tool input (as a node stamps it onto a pending
 * interaction) into the chat-store request. Shared by the snapshot and the
 * durable-event paths so both keep option previews and the preview format.
 */
export function questionRequestFromInput(
  requestId: string,
  input: Record<string, unknown>,
  fallbackQuestion = 'Continue?',
): AskUserQuestionRequest {
  const raw = Array.isArray(input.questions) ? input.questions : []
  const questions: UserQuestion[] = []
  for (const q of raw) {
    if (!q || typeof q !== 'object') continue
    const row = q as Record<string, unknown>
    const question = str(row.question) ?? str(row.header)
    if (!question) continue
    const optionsRaw = Array.isArray(row.options) ? row.options : []
    const options = optionsRaw
      .map((opt) => {
        if (!opt || typeof opt !== 'object') return null
        const o = opt as Record<string, unknown>
        const label = str(o.label) ?? str(o.value)
        if (!label) return null
        const preview = str(o.preview)
        return { label, description: str(o.description) ?? '', ...(preview ? { preview } : {}) }
      })
      .filter((o): o is NonNullable<typeof o> => o != null)
    questions.push({
      question,
      header: str(row.header) ?? question,
      options,
      multiSelect: row.multiSelect === true || row.multiple === true,
    })
  }
  if (questions.length === 0) {
    // Still surface a minimal prompt so the UI can answer and unblock the turn.
    questions.push({
      question: fallbackQuestion,
      header: 'Question',
      options: [
        { label: 'Yes', description: '' },
        { label: 'No', description: '' },
      ],
      multiSelect: false,
    })
  }
  // The node stamps its own toolConfig format onto the tool input (it is what the
  // model was asked to produce) — the desktop's local preference does not apply here.
  const previewFormat = asQuestionPreviewFormat(str(input.previewFormat))
  return {
    requestId,
    lifetime: 'session',
    questions,
    ...(previewFormat ? { previewFormat } : {}),
  }
}

/**
 * Map node question pendingInteraction into chat-store `pendingQuestion`
 * (`AskUserQuestionRequest`).
 */
export function nodePendingToQuestionRequest(
  pending: NodePendingInteraction | null | undefined,
): AskUserQuestionRequest | null {
  if (!pending?.interactionId || pending.kind !== 'question') return null
  const input = pending.input && typeof pending.input === 'object' ? pending.input : {}
  return questionRequestFromInput(pending.interactionId, input)
}

/** @deprecated Use {@link nodePendingToQuestionRequest}. */
export function nodePendingToQuestionPayload(
  pending: NodePendingInteraction | null | undefined,
): { requestId: string; questions: unknown; input: Record<string, unknown> } | null {
  const req = nodePendingToQuestionRequest(pending)
  if (!req) return null
  return {
    requestId: req.requestId,
    questions: req.questions,
    input: pending?.input && typeof pending.input === 'object' ? pending.input : {},
  }
}

/** Map node plan pendingInteraction into chat-store `pendingPlanApproval`. */
export function nodePendingToPlanApprovalRequest(
  pending: NodePendingInteraction | null | undefined,
): PlanApprovalRequest | null {
  if (!pending?.interactionId || pending.kind !== 'plan') return null
  const input =
    pending.input && typeof pending.input === 'object' ? pending.input : {}
  const plan =
    typeof (input as { plan?: unknown }).plan === 'string'
      ? (input as { plan: string }).plan
      : typeof (input as { planContent?: unknown }).planContent === 'string'
        ? (input as { planContent: string }).planContent
        : input.plan && typeof input.plan === 'object'
          ? JSON.stringify(input.plan)
          : 'Plan approval required'
  return {
    requestId: pending.interactionId,
    lifetime: 'session',
    planContent: plan,
    planFilePath:
      typeof (input as { planFilePath?: unknown }).planFilePath === 'string'
        ? (input as { planFilePath: string }).planFilePath
        : '',
    allowedPrompts: Array.isArray((input as { allowedPrompts?: unknown }).allowedPrompts)
      ? ((input as { allowedPrompts: PlanApprovalRequest['allowedPrompts'] }).allowedPrompts)
      : [],
  }
}

/** @deprecated Use {@link nodePendingToPlanApprovalRequest}. */
export function nodePendingToPlanPayload(
  pending: NodePendingInteraction | null | undefined,
): { requestId: string; plan: unknown; input: Record<string, unknown> } | null {
  const req = nodePendingToPlanApprovalRequest(pending)
  if (!req) return null
  return {
    requestId: req.requestId,
    plan: req.planContent,
    input: pending?.input && typeof pending.input === 'object' ? pending.input : {},
  }
}

/** Build pending interaction fields for chat-store from a node session snapshot. */
export function nodePendingInteractionFields(
  pending: NodePendingInteraction | null | undefined,
  /** `NodeSessionSnapshot.pendingInputRequests`; listed after the harness prompt. */
  inputRequests: readonly NodePendingInteraction[] = [],
): {
  pendingPermissions: PermissionRequest[]
  pendingQuestion: AskUserQuestionRequest | null
  pendingPlanApproval: PlanApprovalRequest | null
  awaitingAssistantReply: boolean
} {
  const perm = nodePendingToPermissionRequest(pending)
  const question = nodePendingToQuestionRequest(pending)
  const plan = nodePendingToPlanApprovalRequest(pending)
  const forms = inputRequests.flatMap(request => nodePendingToPermissionRequest(request) ?? [])
  return {
    pendingPermissions: [...(perm ? [perm] : []), ...forms],
    pendingQuestion: question,
    pendingPlanApproval: plan,
    awaitingAssistantReply: Boolean(perm || question || plan || forms.length),
  }
}

export function nodeStatusToAgentStatus(
  status: string | undefined,
): 'idle' | 'streaming' | 'error' {
  if (status === 'streaming') return 'streaming'
  if (status === 'error') return 'error'
  return 'idle'
}

/** Normalize node harnessId into a chat session provider id. */
export function nodeHarnessToProviderId(harnessId: string | undefined | null, acpAgentId?: string | null): string {
  return resolveLegacyHarnessId(harnessId, { acpAgentId }) ?? harnessId ?? 'claude'
}
