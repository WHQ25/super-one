import type { AgentEvent, ContentBlock, HarnessId, ImageAttachment, RemoteSystemInfo } from '@superone/shared/agent-types'
import type { CachedTranscript, CachedWindow } from '@superone/relay-client'
import type { ChatMessage } from '@superone/shared/agent-types'

export type SessionTranscriptCache = {
  get(pairingId: string, projectPath: string, sessionId: string): CachedTranscript | null
  put(pairingId: string, projectPath: string, sessionId: string, transcript: CachedTranscript): void
  getWindow?(pairingId: string, projectPath: string, sessionId: string): CachedWindow | null
  putWindow?(pairingId: string, projectPath: string, sessionId: string, window: CachedWindow): void
}

/** A transcript-window page for the chat view: rows that changed, in the window's order. */
export type WindowPage = {
  messages: ChatMessage[]
  messageOrder: string[]
  /** The rows are the whole window (a jump or a return to the tail), not a change to it. */
  replace: boolean
  hasMoreHistory: boolean
  hasNewerHistory: boolean
}

export type ChatRuntimeHooks = {
  onCommandError?(message: string): void
  onComposerResult?: (result: import('./widget-composer-client').WidgetComposerResult) => void
  onMcpAppToolRequest?: (request: import('@superone/shared/mcp-app-tools').McpAppToolSurfaceRequest) => void
  onCachedHydrate?: () => void
  onDetail?: (event: Extract<AgentEvent, { type: 'remote_detail' }>) => void
  onSessionRecap?: (sessionId: string) => void
  transcripts?: SessionTranscriptCache
  pairingId?: () => string | null
  cacheEnvironmentId?: string | null
  /** Open sessions as transcript windows on hosts that serve them, sized to this viewport. */
  transcriptWindow?: { viewport(): { width: number; height: number } | undefined }
}

export type SystemInfo = RemoteSystemInfo

/** The worktree half of the restore snapshot, kept together so it updates atomically. */
export type SessionWorktreeFacts = {
  isWorktree: boolean
  worktreePath: string | null
  /** Branch recorded at creation; for a worktree session, the worktree's own. */
  gitBranch: string | null
}

export type CreateSessionOptions = {
  draftId?: string
  draftLeaseId?: string
  sandboxMode?: import('@superone/shared/agent-types').SandboxMode
  /** Client-chosen id so the shell can leave the landing before the host answers. */
  sessionId?: string
  /**
   * The project lives on a headless node. A node takes no desktop creation
   * choices: it picks the session id and leaves the checkout's branch alone,
   * so `sessionId` and `gitBranch` stay off the call.
   */
  headlessHost?: boolean
  provider?: HarnessId
  acpAgentId?: string
  permissionMode?: string
  effort?: string
  model?: string
  /** Codex service tier; `null` turns Fast off rather than keeping the host default. */
  serviceTier?: string | null
  gitBranch?: string
  worktreePath?: string
  worktreeBranch?: string
  worktreeMode?: 'branch' | 'attach' | 'detach'
  worktreeBranchName?: string
  worktreeCarryLocalChanges?: boolean
  additionalDirectories?: string[]
  /** ACP session mode picked on the draft. */
  mode?: string
  /** DeepSeek preset picked on the draft. */
  agentPreset?: string
  /** Credential the draft resolved to; `null` is the host default. */
  apiProviderId?: string | null
  /** The session this one continues; the host hands it that session's collaboration channels. */
  continuesFrom?: string
}

export type SendMessageOptions = {
  userMessageContent?: ContentBlock[]
  /** Add to Chat quotes and comments, already appended to the text as the agent reads them. */
  userSelections?: string[]
  replyToEntryId?: string
  quoteText?: string
  attachments?: import('@superone/shared/bot-home').BotHomeAttachmentRef[]
  replyComments?: import('@superone/shared/agent-types').ChatMessageReplyComment[]
  collaborationMode?: string
  images?: ImageAttachment[]; model?: string; effort?: string
  /** OpenCode primary agent for this turn. */
  agent?: string | null
  /** Codex Fast service tier. */
  serviceTier?: string | null
  /** Cursor catalog params (param id → value). */
  modelParams?: Record<string, string>
  /** Claude Ultracode toggle; omitted keeps the session's. */
  ultracode?: boolean
  claudeFastMode?: boolean
  clientMessageId?: string
  inputRequest?: import('@superone/shared/input-request').InputRequestSubmission
  priority?: 'now' | 'next' | 'later'
  steer?: 'now'
}
