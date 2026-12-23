import type { AgentEvent, AgentStatus, AskUserQuestionRequest, ChatMessage, Locale, ScheduledSend } from '@superone/shared/agent-types'
import type { PromptKeyword } from '@superone/shared/prompt-keywords'
import type { ChatWindowRange } from './chat-window'

/** Harness-independent retry state rendered in the active message footer. */
export interface ProjectedApiRetry {
  attempt: number
  maxRetries?: number
  delayMs: number
  message?: string
  phase?: 'retrying' | 'exhausted' | 'failed'
}

/**
 * Session-level facts a turn cannot derive from its own `status`. Without them a
 * turn left in `streaming` by a dropped connection spins forever, and the footer
 * has no live token counter — see `PortableTurnFooter`.
 */
export interface PredecessorTranscriptState {
  sessionId: string
  title?: string | null
  messages: ChatMessage[]
  loading?: boolean
  error?: string | null
  loaded?: boolean
}

export interface SessionProjection {
  /** Authenticated owner of this transcript; localhost links bind here. */
  sourceEnvironmentId?: string | null
  /** The session shown; with the owner, it scopes the detail rows expand. */
  sessionId?: string | null
  /** Mirrors the host's session status; gates the live-turn spinner. */
  sessionStatus?: AgentStatus
  streamingTokens?: { input: number; output: number }
  isCompacting?: boolean
  isSleeping?: boolean
  compactingStartedAt?: number | null
  isRecapping?: boolean
  compactError?: string | null
  apiRetry?: ProjectedApiRetry | null
  /**
   * A turn the phone has sent but the host has not started answering. Until the
   * assistant's `message_start` lands there is no live turn to carry a footer,
   * so this stands in under the last user bubble: `creating` while the session
   * itself is still being created on the host, `sending` once the message is on
   * the wire. `null` once the reply (or an error) arrives.
   */
  pendingTurn?: 'creating' | 'sending' | null
  /**
   * Absolute project root on the host. Used only to turn project-relative
   * markdown file links into paths `previewFile` can act on — the WebView has no
   * transport for host files, so media srcs are deliberately left alone. Tool
   * screenshots and generated images are the one exception: `PortableHostImage`
   * asks the host for them through the `loadImage` native action, and
   * `PortableHostVideo` asks for a clip's first frame through `loadVideoPoster`.
   * Any picture the transcript does display opens fullscreen through `previewImage`. A
   * mermaid expand is the same idea: `previewMermaid` opens a page of its own
   * so pinch-zoom cannot scale the chat document.
   */
  projectPath?: string | null
  /** The question the session waits on; the document draws its form above the composer. */
  pendingQuestion?: AskUserQuestionRequest | null
  pendingAsyncQuestions?: import('@superone/shared/codex-async-question').PendingCodexAsyncQuestion[] | null
  /** Output of a command that is not a chat message, shown above the composer until dismissed. */
  slashCommandOutput?: { command: string; content: string } | null
  /**
   * User messages waiting for the live turn to end, drawn after the transcript
   * like the desktop's. Sent only when the queue changes: a picture the phone
   * queued itself carries its full bytes.
   */
  queuedMessages?: ChatMessage[]
  sessionInbox?: import('@superone/shared/session-inbox').SessionInboxItem[]
  harnessConnection?: import('@superone/shared/session-inbox').HarnessConnectionState | null
  queuedSteer?: boolean
  /** Queued message ids whose steer is in flight; their card shows "Steering…" instead of its actions. */
  steeringQueued?: string[]
  promptKeywords?: PromptKeyword[]
  /**
   * The transcript arrives as a fragment window: native owns paging, a row may
   * hold only part of its message, and pages come back as `TranscriptWindowPage`.
   */
  transcriptWindow?: boolean
  /** A history jump left the window short of the live tail; newer content loads from below. */
  hasNewerHistory?: boolean
  continuedFrom?: string | null
  predecessorTitle?: string | null
  predecessor?: PredecessorTranscriptState | null
}

/** A transcript-window page from native: changed rows and the window's order. */
export interface TranscriptWindowPage {
  messages: ChatMessage[]
  messageOrder: string[]
  /** The rows are the whole window (a jump or a return to the tail). */
  replace: boolean
  hasMoreHistory: boolean
  hasNewerHistory: boolean
}

export type QueuedMessageAction = 'edit' | 'steer'

export interface ReductionProjection extends SessionProjection {
  /** Native selects the empty-history hint independently of media/history arrival. */
  emptyState?: 'voice-starting' | 'voice-ready' | 'voice-stopping' | 'voice-empty' | 'codex' | null
  /** Voice and backing-thread records remain separate; activity rows are never chat messages. */
  conversationView?: 'realtime' | 'thread'
  realtimeActivities?: import('@superone/shared/realtime-transcript-projection').ProjectedRealtimeActivity[]
  /** Optional reliable-delivery receipt; legacy hosts can keep sending bare projections. */
  delivery?: { channelId: string; sequence: number }
  messagePatches?: ChatMessage[]
  messageOrder?: string[]
  hasMoreHistory?: boolean
  historyNavigation?: boolean
  messages?: ChatMessage[]
  labels?: Record<string, string>
  mentionArtwork?: Record<string, string>
  /** MCP server name → icon src (https or data:image). Omitted patches keep the previous map. */
  mcpIcons?: Record<string, string>
  pendingPermission?: {
    requestId: string
    toolName: string
    toolUseId?: string
  } | null
}

export interface ScheduledSendView {
  scheduled: ScheduledSend | null
  available: boolean
  busy: boolean
  error: string
}

export type HostInbound =
  | { type: 'setScheduledSend'; state: ScheduledSendView }
  | ({ type: 'detailUpdate' } & import('@superone/chat-core').DetailUpdate)
  | ({ type: 'initialize' | 'hydrate' } & ReductionProjection)
  | ({ type: 'applyReductionPatch' } & ReductionProjection)
  | ({ type: 'prependHistory' } & ReductionProjection)
  | { type: 'reset' }
  | { type: 'channelToken'; token: string }
  | { type: 'exitMcpAppFullscreen' }
  | { type: 'setConnection'; state: string; epoch: number }
  | { type: 'setTheme'; hue?: number; scheme?: 'light' | 'dark' }
  | {
      type: 'setViewport'
      safeArea?: { top?: number; right?: number; bottom?: number; left?: number }
      fontScale?: number
      locale?: Locale
    }
  | { type: 'setWindow'; range: ChatWindowRange; anchorId?: string }
  | { type: 'scrollToTurn'; turnId: string; behavior?: 'auto' | 'smooth' }
  /**
   * The Markdown file a `markdown-document` view renders (`view-mode.ts`).
   * `directory` is the file's folder on the host: relative links resolve
   * against it, as they do in the desktop's Markdown editor.
   */
  | { type: 'showMarkdownDocument'; text: string; directory: string; path: string }
  /** The text file a `code-document` view lists, scrolled to `line` when given. */
  | { type: 'showCodeDocument'; text: string; path: string; line?: number }
  /**
   * The session the document draws mods for, as the client id the desktop
   * stamps this phone with; `null` when the session's harness draws none.
   */
  | { type: 'setModSession'; sessionId: string | null; clientId: string | null }
  /** A `mod_*` session event, which the native runtime does not reduce. */
  | { type: 'modEvent'; event: AgentEvent }
  | { type: 'nativeActionResult'; requestId: string; result?: unknown; error?: string }
  | { type: 'nativeActionProgress'; requestId: string; progress: unknown }
  /** A private composer result for the widget frame that opened it. */
  | { type: 'composerSettled'; viewId: string; localId: string; outcome?: import('@superone/shared/composer-api').SuperOneComposerOutcome; error?: string }
  | { type: 'mcpAppToolRequest'; request: import('@superone/shared/mcp-app-tools').McpAppToolSurfaceRequest }
  /** An item of the shell's selection menu was tapped; see `useSelectionActions`. */
  | { type: 'selectionAction'; action: import('./selection-actions').SelectionAction }
  /** The comments the composer holds, painted over the transcript. */
  | ({ type: 'setComments' } & import('./TranscriptCommentLayer').TranscriptComments)

export type HostOutbound =
  | { type: 'scheduledSendAction'; action: 'accept' | 'dismiss' | 'cancel'; sessionId: string; sendAt: number }
  | { type: 'ready' }
  | { type: 'transcriptApplied'; channelId: string; sequence: number }
  | { type: 'error'; fatal: true; message: string }
  | { type: 'requestNative'; requestId: string; action: string; payload?: unknown }
  /** A `markdown-document` view painted the document `showMarkdownDocument` sent. */
  | { type: 'documentRendered' }
  | {
      type: 'viewState'
      range: ChatWindowRange
      atBottom: boolean
      anchorId?: string
      expandedKeys?: string[]
    }

export function parseHostInbound(value: unknown): HostInbound | null {
  let candidate = value
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate)
    } catch {
      return null
    }
  }
  if (!candidate || typeof candidate !== 'object') return null
  const type = (candidate as { type?: unknown }).type
  return typeof type === 'string' ? candidate as HostInbound : null
}
