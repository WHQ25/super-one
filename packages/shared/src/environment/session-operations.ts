import type { RewindFilesResult, PermissionMode, SandboxInfo, ContextUsageInfo, McpServerInfo, SideChatStartResult, ScheduledSend, ScheduledSendPatch, HarnessResourcesMap } from '../agent-types'

/** One agent of a workflow run, read from the transcript on the host that ran it. */
export interface WorkflowAgentRecord {
  agentId: string
  /** Host path of the agent's transcript; tailed through `workspace.tailWatch*`. */
  jsonlPath: string
  label: string
  prompt?: string
  toolCount: number
  tokens?: number
  resultText?: string
  result?: unknown
  phase?: string
  state?: string
  /** The caller already holds this finished row: `prompt`, `resultText` and `result` are left out. */
  bodyOmitted?: true
}

/** A finished agent's prompt and result no longer change, so a poll need not carry them again. */
export function workflowAgentSettled(agent: Pick<WorkflowAgentRecord, 'state'>): boolean {
  return agent.state === 'completed' || agent.state === 'failed'
}

/** Optional session families: a host advertises only the operations it implements. */
export interface SessionOperationMethods {
  'session.authorizeMentionApps': {
    input: { miniappIds: string[]; desktopApps: Array<{ app: string; bundleId: string }> }
    result: { miniappIds: string[]; desktopAppsGranted: boolean; chromeBrowserBundleIds: string[] }
  }
  /** One answer per question of a Codex agent message's async question item. */
  'session.answerAsyncQuestion': { input: { messageId: string; itemId: string; answers: string[] }; result: { reply: string } }
  'session.dequeue': { input: { clientMessageId: string }; result: { removed: boolean } }
  'session.steer': { input: { clientMessageId: string }; result: { ok: boolean } }
  'session.forceRecover': { input: { message?: string }; result: { ok: true } }
  /** Kill the previous runtime process the session waits on (`runtime_handoff`); `ok` false when it waits on none. */
  'session.forceQuitPreviousRuntime': { input: Record<string, never>; result: { ok: boolean } }
  'session.reportWorktreeRemoved': { input: Record<string, never>; result: null }
  'session.scheduledSend.get': { input: Record<string, never>; result: ScheduledSend | null }
  'session.scheduledSend.set': { input: { patch: ScheduledSendPatch }; result: ScheduledSend | null }
  'session.scheduledSend.clear': { input: Record<string, never>; result: null }
  'session.sideChatStart': { input: Record<string, never>; result: SideChatStartResult }
  'session.sideChatClose': { input: Record<string, never>; result: boolean }
  'session.contextUsage': { input: Record<string, never>; result: ContextUsageInfo | null }
  /** Sample a prompt suggestion for a thread whose latest turn already finished. */
  'session.catchUpPrompt': { input: Record<string, never>; result: { ok: boolean } }
  'session.mcpStatus': { input: Record<string, never>; result: McpServerInfo[] }
  'session.mcpAuthenticate': { input: { serverName: string }; result: null }
  'session.refreshResources': { input: Record<string, never>; result: Partial<HarnessResourcesMap> | null }
  'session.inbox.list': { input: Record<string, never>; result: import('../session-inbox').SessionInboxItem[] }
  'session.inbox.cancel': { input: { inboxId: string }; result: { ok: true } }
  'session.inbox.update': { input: { inboxId: string; delivery: 'steer' | 'queue' }; result: { ok: true } }
  'session.connection.reconnect': { input: Record<string, never>; result: { ok: boolean } }
  /** Unread collaboration mail held on this host. Reading it never advances the agent's retrieval cursor. */
  'session.collaborationMailbox.list': { input: Record<string, never>; result: import('../collaboration-mailbox').CollaborationMailboxMessage[] }
  'session.stopTask': { input: { taskId: string }; result: boolean }
  'session.backgroundTasks': { input: { toolUseId?: string }; result: boolean }
  'session.startQueued': { input: Record<string, never>; result: boolean }
  'session.reset': { input: { newSessionId?: string }; result: { permissionMode: PermissionMode; sandboxInfo: SandboxInfo } | null }
  'session.rewind': { input: { checkpointId: string; mode: 'files' | 'conversation' | 'code+chat' }; result: RewindFilesResult }
  'session.previewRewind': { input: { checkpointId: string }; result: RewindFilesResult }
  'session.truncateAtCheckpoint': { input: { checkpointId: string }; result: boolean }
  /**
   * A workflow run's agents, from its transcript directory on the session's host.
   * `have` names the finished agents the caller already holds; they come back `bodyOmitted`.
   */
  'session.workflowAgents': { input: { transcriptDir: string; have?: string[] }; result: WorkflowAgentRecord[] }
  /** A workflow script on the session's host; null when missing or outside the workflow locations. */
  'session.workflowScript': { input: { path: string }; result: string | null }
}
export type SessionOperationMethod = keyof SessionOperationMethods
export const SESSION_OPERATION_METHODS: ReadonlySet<string> = new Set([
  'session.authorizeMentionApps',
  'session.answerAsyncQuestion',
  'session.dequeue', 'session.steer',
  'session.reportWorktreeRemoved',
  'session.forceRecover',
  'session.forceQuitPreviousRuntime',
  'session.scheduledSend.get', 'session.scheduledSend.set', 'session.scheduledSend.clear',
  'session.sideChatStart', 'session.sideChatClose',
  'session.contextUsage', 'session.catchUpPrompt', 'session.mcpStatus', 'session.mcpAuthenticate', 'session.refreshResources',
  'session.inbox.list', 'session.inbox.cancel', 'session.inbox.update',
  'session.connection.reconnect',
  'session.collaborationMailbox.list',
  'session.stopTask', 'session.backgroundTasks', 'session.startQueued', 'session.reset',
  'session.rewind', 'session.previewRewind', 'session.truncateAtCheckpoint',
  'session.workflowAgents', 'session.workflowScript',
])
export const SESSION_OPERATION_READS: ReadonlySet<string> = new Set(['session.scheduledSend.get', 'session.previewRewind', 'session.contextUsage', 'session.catchUpPrompt', 'session.mcpStatus', 'session.inbox.list', 'session.connection.reconnect', 'session.collaborationMailbox.list', 'session.workflowAgents', 'session.workflowScript'])

export interface SessionListOperationMethods {
  'sessionList.scheduledSends': { input: Record<string, never>; result: ScheduledSend[] }
  'sessionList.deleteOlderThan': { input: { projectId: string; cutoffDate: string }; result: string[] }
}
export type SessionListOperationMethod = keyof SessionListOperationMethods
export const SESSION_LIST_OPERATION_METHODS: ReadonlySet<string> = new Set(['sessionList.scheduledSends', 'sessionList.deleteOlderThan'])
export interface SessionListControl { sessionId: string; leaseId: string; generation: string }
