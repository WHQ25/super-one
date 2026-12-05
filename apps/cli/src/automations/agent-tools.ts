import type { AutomationToolGate, NodeSessionRecord } from '@superone/runtime/session'
import {
  executeNodeAutomationTool,
  gateNodeAutomationCall,
  isAutomationToolName,
  type AutomationStore,
  type NodeAutomationConfirmDecision,
  type NodeAutomationConfirmRequest,
  type NodeAutomationToolContext,
  type NodeAutomationToolReply,
} from '@superone/runtime/automations'

export interface NodeAutomationToolsDeps {
  store: Pick<AutomationStore, 'listForProject' | 'get' | 'create' | 'update' | 'delete'>
  session: (sessionId: string) => NodeSessionRecord | null
  projectPath: (projectId: string) => string | null
  confirm: (sessionId: string, request: NodeAutomationConfirmRequest) => Promise<NodeAutomationConfirmDecision>
}

export interface NodeAutomationTools {
  call(sessionId: string, toolName: string, args: unknown, signal?: AbortSignal): Promise<NodeAutomationToolReply>
  gate: AutomationToolGate
}

function errorReply(message: string): NodeAutomationToolReply {
  return { content: [{ type: 'text', text: JSON.stringify({ status: 'error', message }) }], isError: true }
}

export function createNodeAutomationTools(deps: NodeAutomationToolsDeps): NodeAutomationTools {
  const contextFor = (sessionId: string): NodeAutomationToolContext | null => {
    const session = deps.session(sessionId)
    const projectPath = session && !session.closed ? deps.projectPath(session.projectId) : null
    if (!session || !projectPath) return null
    return {
      store: deps.store,
      session: {
        sessionId,
        projectId: session.projectId,
        projectPath,
        harnessId: session.harnessId,
        model: session.model,
        effort: session.effort,
        mode: session.mode,
        apiProviderId: session.apiProviderId,
        botOwner: session.botOwner,
      },
      confirm: (request) => deps.confirm(sessionId, request),
    }
  }

  return {
    call: async (sessionId, toolName, args, signal) => {
      if (!isAutomationToolName(toolName)) return errorReply(`Unknown automation tool: ${toolName}`)
      const ctx = contextFor(sessionId)
      if (!ctx) return errorReply('No project path for the current session. Open a project first.')
      return executeNodeAutomationTool(toolName, args, { ...ctx, ...(signal ? { signal } : {}) })
    },
    gate: async ({ sessionId, toolName, args, signal, defaultToNo, decisionReason }) => {
      const ctx = contextFor(sessionId)
      if (!ctx) return { status: 'allowed' }
      return gateNodeAutomationCall(ctx, toolName, args, { signal, defaultToNo, decisionReason })
    },
  }
}
