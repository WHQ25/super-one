import type { MessageDisplayFields } from '@superone/shared/message-display'
import type { ChatMessageSource, CodexTimelineMetadata } from '@superone/shared/agent-types'
import type { TurnImageAttachment } from './types'
import type { MentionedSessionData } from './mention-context'
import type { InputAdmission } from './input-admission'

export interface TurnOpts extends MessageDisplayFields {
  inputAdmission?: InputAdmission
  parkInComposer?: boolean
  steerPriority?: 'now' | 'next'
  clientMessageId?: string
  echoUserMessage?: boolean
  text: string
  requestId?: string
  model?: string | null
  effort?: string | null
  serviceTier?: string | null
  agent?: string | null
  images?: TurnImageAttachment[]
  permissionMode?: string | null
  sandboxMode?: string | null
  additionalDirectories?: string[]
  enabledSkills?: string[]
  disabledSkills?: string[]
  apiProviderId?: string | null
  /** Codex turn kind (run|steer|review|compact). */
  turnKind?: 'run' | 'steer' | 'review' | 'compact' | null
  parentTurnId?: string
  rootTurnId?: string
  collaborationMode?: string | Record<string, unknown> | null
  reviewTarget?: unknown
  /**
   * Who wrote the text (see TurnRunner `source`). Transcript/events store a
   * redacted copy so collaboration credentials never leak into the UI snapshot.
   */
  source?: ChatMessageSource
  /** Voice delegation stamp. The consumed user row carries it into the transcript. */
  codexTimeline?: CodexTimelineMetadata
  /** Claude Ultracode from this turn on; omitted keeps the live process's. */
  ultracode?: boolean
  claudeFastMode?: boolean
  /** Mentioned sessions on other machines, read by the sending desktop. Model input only. */
  mentionedSessions?: MentionedSessionData[]
  /** The transcript user row this turn runs; absent for a model-only host wake. */
  userBlockId?: string
}
