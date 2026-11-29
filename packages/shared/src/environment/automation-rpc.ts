/**
 * Node automation management RPC contracts.
 *
 * Electron-free. Desktop remote gateway calls these against a remote
 * environment; local desktop still uses in-process AutomationService.
 * Shapes align with `@superone/shared/agent-types` Automation for UI reuse.
 */

import type {
  AgentRunConfig,
  AutomationRunStatus,
  AutomationSchedule,
  CreateAutomationRequest,
  UpdateAutomationRequest,
} from '../agent-types'

/** Wire shape returned by automation.list / create / update. */
export interface NodeAutomation {
  id: string
  projectId: string
  projectPath: string
  name: string
  prompt: string
  agentConfig: AgentRunConfig
  schedule: AutomationSchedule
  enabled: boolean
  lastRunAt?: string
  lastRunStatus?: AutomationRunStatus
  lastRunSessionId?: string
  nextRunAt?: string
  createdAt: string
  updatedAt: string
  /** A bot's routine (docs/features/bots.md §On a paired node). */
  botId?: string
  runTarget?: 'isolated' | 'home'
}

/**
 * Makes the routine a bot's: `promptAppend` is the bot's launch prompt for its
 * run sessions. Sent by the desktop that owns a bot bound to this node.
 */
export interface AutomationBotRoutine {
  botId: string
  runTarget: 'isolated' | 'home'
  promptAppend?: string
}

export interface AutomationListRequest {
  projectId: string
}

export interface AutomationListResult {
  automations: NodeAutomation[]
}

export interface AutomationCreateRequest extends Omit<CreateAutomationRequest, 'botId' | 'runTarget'> {
  projectId: string
  bot?: AutomationBotRoutine
}

export interface AutomationCreateResult {
  automation: NodeAutomation
}

export interface AutomationUpdateRequest extends Omit<UpdateAutomationRequest, 'botId' | 'runTarget'> {
  automationId: string
  /** A bot routine's run target or refreshed launch prompt; the bot itself never changes. */
  bot?: Partial<Omit<AutomationBotRoutine, 'botId'>>
  /** Optional scope check; when set must match the row's project. */
  projectId?: string
}

export interface AutomationUpdateResult {
  automation: NodeAutomation
}

export interface AutomationDeleteRequest {
  automationId: string
  projectId?: string
}

export interface AutomationDeleteResult {
  ok: true
}

export interface AutomationRunNowRequest {
  automationId: string
  projectId?: string
}

export interface AutomationRunNowResult {
  automationId: string
  status: string
  sessionId?: string
}

/** Typed desktop-to-host automation calls; the scheduler stays on its owning host. */
export interface AutomationCallMethods {
  'automation.list': { input: AutomationListRequest; result: AutomationListResult }
  'automation.create': { input: AutomationCreateRequest; result: AutomationCreateResult }
  'automation.update': { input: AutomationUpdateRequest; result: AutomationUpdateResult }
  'automation.delete': { input: AutomationDeleteRequest; result: AutomationDeleteResult }
  'automation.runNow': { input: AutomationRunNowRequest; result: AutomationRunNowResult }
}
export type AutomationCallMethod = keyof AutomationCallMethods
export const AUTOMATION_CALL_METHODS: ReadonlySet<string> = new Set([
  'automation.list', 'automation.create', 'automation.update', 'automation.delete', 'automation.runNow',
])
