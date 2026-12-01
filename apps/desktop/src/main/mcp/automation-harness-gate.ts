import type { AutomationConfirmPayload } from '@superone/shared/agent-types'
import type { SessionTitleSetter } from './superone-mcp-builtins'
import { getSessionHost } from './superone-mcp-server'
import {
  openAutomationConfirm,
  prepareAutomationApply,
  prepareAutomationDelete,
  storeAutomationConfirmOverride,
  type AutomationApplyArgs,
  type AutomationDeleteArgs,
  type AutomationToolDeps,
} from './automation-tools'

export type AutomationGateAuthorization =
  | { status: 'allowed' }
  | { status: 'rejected'; reason: string }
  | { status: 'cancelled'; reason: string }

export interface AutomationGateOptions {
  signal?: AbortSignal
  defaultToNo?: boolean
  decisionReason?: string
}

export const AUTOMATION_APPLY_QUALIFIED = 'mcp__superone__automation_apply'
export const AUTOMATION_DELETE_QUALIFIED = 'mcp__superone__automation_delete'

export function isAutomationTool(qualifiedName: string): boolean {
  return qualifiedName === AUTOMATION_APPLY_QUALIFIED || qualifiedName === AUTOMATION_DELETE_QUALIFIED
}

async function runAutomationConfirm(
  session: SessionTitleSetter,
  opts: {
    toolName: 'mcp__superone__automation_apply' | 'mcp__superone__automation_delete'
    payload: AutomationConfirmPayload
    input: Record<string, unknown>
    riskLevel: 'medium' | 'high'
    abortErrorMessage: string
    cancelReason: string
    rejectReason: string
    gateOpts: AutomationGateOptions
    onAccept?: (outcome: Awaited<ReturnType<typeof openAutomationConfirm>>) => void
  },
): Promise<AutomationGateAuthorization> {
  try {
    const outcome = await openAutomationConfirm(session, {
      toolName: opts.toolName,
      payload: opts.payload,
      input: opts.input,
      riskLevel: opts.riskLevel,
      abortErrorMessage: opts.abortErrorMessage,
      signal: opts.gateOpts.signal,
      defaultToNo: opts.gateOpts.defaultToNo,
      decisionReason: opts.gateOpts.decisionReason,
    })
    if (outcome.action === 'accept') {
      opts.onAccept?.(outcome)
      return { status: 'allowed' }
    }
    return outcome.action === 'cancel'
      ? { status: 'cancelled', reason: opts.cancelReason }
      : { status: 'rejected', reason: opts.rejectReason }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    if (opts.gateOpts.signal?.aborted || /timed out|cancelled/i.test(reason)) {
      return { status: 'cancelled', reason }
    }
    return { status: 'rejected', reason }
  }
}

export async function gateAutomationCall(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown>,
  opts: AutomationGateOptions = {},
): Promise<AutomationGateAuthorization> {
  const sessionHost = getSessionHost()
  const session = sessionHost?.getSession(sessionId)
  if (!session?.projectPath || !session.emitHostEvent) {
    return { status: 'allowed' }
  }

  const deps: AutomationToolDeps = {
    sessionId,
    sessionHost: sessionHost ?? null,
    signal: opts.signal,
  }

  if (toolName === AUTOMATION_APPLY_QUALIFIED) {
    const prepared = await prepareAutomationApply(input as unknown as AutomationApplyArgs, deps)
    if ('error' in prepared) {
      // The handler answers with the same error, except when a node could not be asked: it might answer the handler, which would then change the routine unconfirmed.
      return prepared.blocked ? { status: 'rejected', reason: prepared.blocked } : { status: 'allowed' }
    }
    if (prepared.kind === 'create') {
      if (prepared.owner && prepared.owner.callerBotId && prepared.owner.botId === prepared.owner.callerBotId) {
        return { status: 'allowed' }
      }
      return runAutomationConfirm(session, {
        toolName: AUTOMATION_APPLY_QUALIFIED,
        payload: prepared.payload,
        input: prepared.confirmInput,
        riskLevel: 'medium',
        abortErrorMessage: 'Automation create cancelled',
        cancelReason: 'User cancelled automation create.',
        rejectReason: 'User did not approve automation create.',
        gateOpts: opts,
        onAccept: (outcome) => {
          if (outcome.agentConfig !== undefined || outcome.enabled !== undefined) {
            storeAutomationConfirmOverride(sessionId, {
              action: 'create',
              name: prepared.data.name,
              ...(outcome.agentConfig ? { agentConfig: outcome.agentConfig } : {}),
              ...(outcome.enabled !== undefined ? { enabled: outcome.enabled } : {}),
            })
          }
        },
      })
    }

    if (prepared.existingOwner && prepared.existingOwner.callerBotId && prepared.existingOwner.botId === prepared.existingOwner.callerBotId) {
      return { status: 'allowed' }
    }
    return runAutomationConfirm(session, {
      toolName: AUTOMATION_APPLY_QUALIFIED,
      payload: prepared.payload,
      input: prepared.confirmInput,
      riskLevel: 'medium',
      abortErrorMessage: 'Automation update cancelled',
      cancelReason: 'User cancelled automation update.',
      rejectReason: 'User did not approve automation update.',
      gateOpts: opts,
      onAccept: (outcome) => {
        if (outcome.agentConfig !== undefined || outcome.enabled !== undefined) {
          storeAutomationConfirmOverride(sessionId, {
            action: 'update',
            id: prepared.id,
            ...(outcome.agentConfig ? { agentConfig: outcome.agentConfig } : {}),
            ...(outcome.enabled !== undefined ? { enabled: outcome.enabled } : {}),
          })
        }
      },
    })
  }

  if (toolName === AUTOMATION_DELETE_QUALIFIED) {
    const prepared = await prepareAutomationDelete(input as unknown as AutomationDeleteArgs, deps)
    if ('error' in prepared && prepared.blocked) return { status: 'rejected', reason: prepared.blocked }
    if ('error' in prepared || 'notFoundResult' in prepared) {
      return { status: 'allowed' }
    }
    if (prepared.isSelfBotRoutine) {
      return { status: 'allowed' }
    }
    return runAutomationConfirm(session, {
      toolName: AUTOMATION_DELETE_QUALIFIED,
      payload: prepared.payload,
      input: prepared.confirmInput,
      riskLevel: 'high',
      abortErrorMessage: 'Automation delete cancelled',
      cancelReason: 'User cancelled automation deletion.',
      rejectReason: 'User did not approve automation deletion.',
      gateOpts: opts,
    })
  }

  return { status: 'allowed' }
}
