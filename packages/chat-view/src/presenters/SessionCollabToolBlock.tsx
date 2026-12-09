import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Inbox, Send, Unlink, Users } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { sessionLinkOn } from '@superone/shared/session-link'
import { SessionChip } from './SessionChip'
import {
  ToolName,
  ToolStatusBadge,
  ToolStatusIcon,
  toolOutcomeLabel,
  toolRowSurfaceClass,
  type ToolRowTone,
} from './ToolRow'

export function collabHeaderLabel(
  toolName: string,
  isStreaming: boolean,
  t: (key: string) => string,
): string {
  const isRequest = toolName === 'session_collab_request' || toolName === 'session_request_agents_collab'
  const isStart = toolName === 'session_collab_start' || toolName === 'session_start'
  const isSend = toolName === 'session_collab_send' || toolName === 'session_send'
  const isRetrieve = toolName === 'session_collab_retrieve'
    || toolName === 'session_collab_wait'
    || toolName === 'session_wait'
  if (isRequest) {
    return isStreaming
      ? t('chat.toolBlock.collab.requestingCollaboration')
      : t('chat.toolBlock.collab.collaborationRequested')
  }
  if (isStart) {
    return isStreaming
      ? t('chat.toolBlock.collab.startingCollaborationSession')
      : t('chat.toolBlock.collab.collaborationSessionStarted')
  }
  if (isSend) {
    return isStreaming
      ? t('chat.toolBlock.collab.sendingMessage')
      : t('chat.toolBlock.collab.messageSent')
  }
  if (isRetrieve) {
    return isStreaming
      ? t('chat.toolBlock.collab.retrievingMessages')
      : t('chat.toolBlock.collab.messagesRetrieved')
  }
  if (toolName === 'session_collab_detach') {
    return isStreaming
      ? t('chat.toolBlock.collab.detachingSession')
      : t('chat.toolBlock.collab.sessionDetached')
  }
  return toolName.replace(/_/g, ' ')
}

export const COLLAB_TOOLS = new Set([
  'session_collab_request',
  'session_collab_start',
  'session_collab_send',
  'session_collab_retrieve',
  'session_collab_detach',
  // Legacy names (in case older transcripts still reference them)
  'session_request_agents_collab',
  'session_start',
  'session_send',
  'session_wait',
  'session_collab_wait',
])

function parseCollabResult(result: string | null | undefined): Record<string, unknown> | null {
  if (!result) return null
  try {
    const parsed = JSON.parse(result) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function peerTitleFromRecord(rec: Record<string, unknown> | null | undefined): string {
  if (!rec) return ''
  if (typeof rec.title === 'string' && rec.title.trim()) return rec.title.trim()
  if (typeof rec.name === 'string' && rec.name.trim()) return rec.name.trim()
  return 'Agent'
}

function peerSessionIdFromRecord(rec: Record<string, unknown> | null | undefined): string | undefined {
  if (!rec) return undefined
  return typeof rec.sessionId === 'string' && rec.sessionId.trim()
    ? rec.sessionId.trim()
    : undefined
}

/** Peer title, as a session chip when the payload names the session. */
function PeerTitle({
  sessionId,
  environmentId,
  title,
  className,
}: {
  sessionId?: string
  /** The machine the session runs on, when it is not this host. */
  environmentId?: string
  title: string
  className?: string
}) {
  return sessionId
    ? <SessionChip href={sessionLinkOn(sessionId, environmentId)} label={title} className={cn('min-w-0 translate-y-0', className)} />
    : <span className={cn('min-w-0 truncate', className)}>{title}</span>
}

function launchNameRole(launch: Record<string, unknown>): string {
  const config = launch.config && typeof launch.config === 'object'
    ? launch.config as Record<string, unknown>
    : null
  const candidates = [launch.title, config?.title, launch.name, config?.name]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  if (typeof launch.launchId === 'string' && launch.launchId.length <= 32) return launch.launchId
  return 'Agent'
}

function requestSummary(
  launches: unknown[],
  resultLaunches: unknown[] | null,
  agentCountLabel: (count: number) => string,
): string {
  const source = (resultLaunches && resultLaunches.length > 0 ? resultLaunches : launches)
    .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
  if (source.length === 0) return ''
  if (source.length === 1) return launchNameRole(source[0])
  return agentCountLabel(source.length)
}

/** Markdown preview; collapsed by max-height (~3 lines), expand for full body. */
function CollabMessageBody({
  content,
  renderMarkdown,
}: {
  content: string
  renderMarkdown: (content: string) => ReactNode
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const textRef = useRef<HTMLDivElement>(null)
  const [clamped, setClamped] = useState(false)

  // An open body is interactive regardless; closing it measures again.
  useLayoutEffect(() => {
    if (open) return
    const el = textRef.current
    if (!el) return
    setClamped(el.scrollHeight > el.clientHeight + 1)
  }, [content, open])

  return (
    <div className="min-w-0">
      <div
        ref={textRef}
        role={clamped || open ? 'button' : undefined}
        tabIndex={clamped || open ? 0 : undefined}
        className={cn(
          'min-w-0 break-words text-foreground',
          // max-height clamps block Markdown (line-clamp fails on nested block elements)
          !open && 'max-h-[10.5em] overflow-hidden',
          (clamped || open) && 'cursor-pointer',
        )}
        onClick={(e) => {
          if (!clamped && !open) return
          // Keep link / code selection clicks from toggling collapse
          if ((e.target as HTMLElement).closest('a, button, pre, code')) return
          e.stopPropagation()
          setOpen((v) => !v)
        }}
        onKeyDown={(e) => {
          if ((!clamped && !open) || (e.key !== 'Enter' && e.key !== ' ')) return
          e.preventDefault()
          e.stopPropagation()
          setOpen((v) => !v)
        }}
      >
        {renderMarkdown(content)}
      </div>
      {(clamped || open) && (
        <button
          type="button"
          className="mt-0.5 text-xs text-muted-foreground hover:text-foreground"
          onClick={(e) => {
            e.stopPropagation()
            setOpen((v) => !v)
          }}
        >
          {open
            ? t('chat.toolBlock.collab.showLessMessage')
            : t('chat.toolBlock.collab.showFullMessage')}
        </button>
      )}
    </div>
  )
}

type CollabDetailRow = { label: string; value: string }
type CollabInboxMessage = {
  from?: string
  fromSessionId?: string
  to?: string
  toSessionId?: string
  content: string
}

export interface SessionCollabToolBlockPresenterProps {
  toolName: string
  params: Record<string, unknown>
  result: string | null | undefined
  isStreaming: boolean
  isError?: boolean
  isDenied?: boolean
  allowExpand?: boolean
  renderMarkdown: (content: string) => ReactNode
  onExpandedChange?: (expanded: boolean) => void
  /** The opened body while a summarized row's detail loads. */
  pendingDetails?: ReactNode
}

export function SessionCollabToolBlockPresenter({
  toolName,
  params,
  result,
  isStreaming,
  isError,
  isDenied,
  allowExpand = true,
  renderMarkdown,
  onExpandedChange,
  pendingDetails,
}: SessionCollabToolBlockPresenterProps) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const parsed = parseCollabResult(result)
  const status = typeof parsed?.status === 'string' ? parsed.status : ''
  const collabTone: ToolRowTone = isDenied || status === 'rejected' || status === 'cancelled'
    ? 'denied'
    : isError ? 'error' : 'default'

  let Icon: typeof Users | typeof Send | typeof Inbox | typeof Unlink = Users
  let label = toolName
  /** Plain summary when no session link is available. */
  let summary = ''
  /** Optional peer title + session id for clickable navigation in the header. */
  let summaryPeer: { title: string; sessionId?: string; environmentId?: string } | null = null
  /** Optional trailing text after the peer title (e.g. send prompt). */
  let summarySuffix = ''
  const detailRows: CollabDetailRow[] = []
  /** Retrieve success: message cards with clampable bodies. */
  let inboxMessages: CollabInboxMessage[] = []
  let expandable = false
  /** When start succeeds, header title can jump to the new session. */
  let headerSessionId: string | undefined

  const isRequest = toolName === 'session_collab_request' || toolName === 'session_request_agents_collab'
  const isStart = toolName === 'session_collab_start' || toolName === 'session_start'
  const isSend = toolName === 'session_collab_send' || toolName === 'session_send'
  const isRetrieve = toolName === 'session_collab_retrieve'
    || toolName === 'session_collab_wait'
    || toolName === 'session_wait'

  if (isRequest) {
    Icon = Users
    const inputLaunches = Array.isArray(params.launches) ? params.launches : []
    const resultLaunches = Array.isArray(parsed?.launches) ? parsed.launches : null
    summary = requestSummary(
      inputLaunches,
      resultLaunches,
      (count) => t('chat.toolBlock.collab.agentCount', { count }),
    )
    label = toolOutcomeLabel({
      streaming: isStreaming,
      interrupted: collabTone !== 'default',
      streamingLabel: t('chat.toolBlock.collab.requestingCollaboration'),
      actionLabel: t('chat.toolBlock.collab.requestCollaboration'),
      doneLabel: t('chat.toolBlock.collab.collaborationRequested'),
    })
  } else if (isStart) {
    Icon = Users
    const title = typeof parsed?.title === 'string' && parsed.title.trim()
      ? parsed.title.trim()
      : typeof parsed?.name === 'string' && parsed.name.trim()
        ? parsed.name.trim()
        : ''
    const sid = typeof parsed?.sessionId === 'string' ? parsed.sessionId : undefined
    // A session started or linked on another machine opens there.
    const environmentId = typeof parsed?.environmentId === 'string' && parsed.environmentId ? parsed.environmentId : undefined
    if (title) {
      summaryPeer = { title, sessionId: sid, ...(environmentId ? { environmentId } : {}) }
      headerSessionId = sid
    } else {
      summary = t('chat.toolBlock.collab.agentSession')
    }
    label = isStreaming
      ? t('chat.toolBlock.collab.startingCollaborationSession')
      : t('chat.toolBlock.collab.collaborationSessionStarted')
    if (parsed?.reused === true) {
      summarySuffix = t('chat.toolBlock.collab.reused')
    }
    // The brief is passed here (not at request time); show it above the launch details.
    const task = typeof params.task === 'string' ? params.task.trim() : ''
    if (task && !isStreaming) {
      expandable = true
      inboxMessages = [{ content: task }]
    }
    const config = parsed?.config && typeof parsed.config === 'object' && !Array.isArray(parsed.config)
      ? parsed.config as Record<string, unknown>
      : null
    if (config && !isStreaming) {
      expandable = true
      if (typeof config.name === 'string' && config.name) {
        detailRows.push({ label: t('chat.toolBlock.collab.fields.name'), value: config.name })
      }
      if (typeof config.role === 'string' && config.role) {
        detailRows.push({ label: t('chat.toolBlock.collab.fields.role'), value: config.role })
      }
      if (typeof config.model === 'string' && config.model) {
        detailRows.push({ label: t('chat.toolBlock.collab.fields.model'), value: config.model })
      }
      if (typeof config.effort === 'string' && config.effort) {
        detailRows.push({ label: t('chat.toolBlock.collab.fields.effort'), value: config.effort })
      }
      if (typeof config.permissionMode === 'string' && config.permissionMode) {
        detailRows.push({ label: t('chat.toolBlock.collab.fields.permission'), value: config.permissionMode })
      }
      if (typeof config.sandboxMode === 'string' && config.sandboxMode) {
        detailRows.push({ label: t('chat.toolBlock.collab.fields.sandbox'), value: config.sandboxMode })
      }
      if (typeof config.cwd === 'string' && config.cwd) {
        detailRows.push({ label: t('chat.toolBlock.collab.fields.cwd'), value: config.cwd })
      }
      if (sid) {
        detailRows.push({ label: t('chat.toolBlock.collab.fields.sessionId'), value: sid })
      }
    }
  } else if (isSend) {
    Icon = Send
    const to = parsed?.to && typeof parsed.to === 'object' && !Array.isArray(parsed.to)
      ? parsed.to as Record<string, unknown>
      : null
    const peer = peerTitleFromRecord(to)
    const peerSid = peerSessionIdFromRecord(to)
      ?? (typeof parsed?.peerSessionId === 'string' ? parsed.peerSessionId : undefined)
    // Header: label + peer only — message body lives in the expandable panel.
    if (peer) {
      summaryPeer = { title: peer, sessionId: peerSid }
    }
    label = isStreaming
      ? t('chat.toolBlock.collab.sendingMessage')
      : t('chat.toolBlock.collab.messageSent')
    const content = String(params.content ?? '')
    if (content && !isStreaming) {
      expandable = true
      inboxMessages = [{
        to: peer || undefined,
        toSessionId: peerSid,
        content,
      }]
    }
  } else if (isRetrieve) {
    Icon = Inbox
    const messages = Array.isArray(parsed?.messages) ? parsed.messages : []
    // Optional remaining-in-mailbox count (legacy wait / future fields). Hide when 0.
    const remainingRaw = parsed?.remaining
    const remaining = typeof remainingRaw === 'number' && Number.isFinite(remainingRaw)
      ? Math.max(0, Math.floor(remainingRaw))
      : null

    if (isStreaming) {
      label = t('chat.toolBlock.collab.retrievingMessages')
      summary = ''
    } else if (status === 'empty' || status === 'timeout' || messages.length === 0) {
      // `timeout` kept for legacy session_collab_wait transcripts
      label = t('chat.toolBlock.collab.noMessages')
      // Don't surface "0 remaining" — empty inbox is already the label.
      summary = remaining != null && remaining > 0
        ? t('chat.toolBlock.collab.remainingCount', { count: remaining })
        : ''
    } else {
      // Lead with how many messages arrived this retrieve — not peer count / remaining.
      label = t('chat.toolBlock.collab.receivedMessageCount', { count: messages.length })
      summary = remaining != null && remaining > 0
        ? t('chat.toolBlock.collab.remainingCount', { count: remaining })
        : ''
      expandable = true
      inboxMessages = messages.map((raw) => {
        const msg = raw as Record<string, unknown>
        const fromRec = msg.from && typeof msg.from === 'object'
          ? msg.from as Record<string, unknown>
          : null
        return {
          from: peerTitleFromRecord(fromRec) || undefined,
          fromSessionId: peerSessionIdFromRecord(fromRec)
            ?? (typeof msg.fromSessionId === 'string' ? msg.fromSessionId : undefined),
          content: typeof msg.content === 'string' ? msg.content : '',
        }
      })
    }
  } else if (toolName === 'session_collab_detach') {
    Icon = Unlink
    label = toolOutcomeLabel({
      streaming: isStreaming,
      interrupted: collabTone !== 'default',
      streamingLabel: t('chat.toolBlock.collab.detachingSession'),
      actionLabel: t('chat.toolBlock.collab.detachSession'),
      doneLabel: t('chat.toolBlock.collab.sessionDetached'),
    })
    const title = typeof parsed?.title === 'string' ? parsed.title.trim() : ''
    const sid = peerSessionIdFromRecord(parsed)
      ?? (typeof params.sessionId === 'string' && params.sessionId.trim() ? params.sessionId.trim() : undefined)
    if (title) summaryPeer = { title, sessionId: sid }
    // Unread mail the detach handed over; retrieve can no longer read it.
    const messages = Array.isArray(parsed?.messages) ? parsed.messages : []
    if (messages.length > 0 && !isStreaming) {
      summarySuffix = t('chat.toolBlock.collab.messageCount', { count: messages.length })
      expandable = true
      inboxMessages = messages.map((raw) => {
        const msg = raw as Record<string, unknown>
        return {
          from: title || undefined,
          fromSessionId: sid,
          content: typeof msg.content === 'string' ? msg.content : '',
        }
      })
    }
  }

  const streamingDots = isStreaming && !/[.…]$/.test(label) ? '…' : ''
  const header = (
    <>
      <ToolStatusIcon
        tone={collabTone}
        fallback={<Icon className="size-3 shrink-0 text-muted-foreground" />}
      />
      <ToolName streaming={isStreaming && !isDenied} tone={collabTone}>
        {label}{streamingDots}
      </ToolName>
      {summaryPeer && (
        <PeerTitle
          sessionId={summaryPeer.sessionId ?? headerSessionId}
          environmentId={summaryPeer.environmentId}
          title={summaryPeer.title}
          // A plain title stays a muted summary; a chip reads like every other session chip.
          className={cn('shrink', !(summaryPeer.sessionId ?? headerSessionId) && 'text-muted-foreground')}
        />
      )}
      {summary && !summaryPeer && (
        <span className="min-w-0 truncate text-muted-foreground">{summary}</span>
      )}
      {summarySuffix && (
        <span className="min-w-0 truncate text-muted-foreground">{summarySuffix}</span>
      )}
      <ToolStatusBadge tone={collabTone} />
    </>
  )

  const hasExpandBody = expandable && (detailRows.length > 0 || inboxMessages.length > 0)
  if (!allowExpand || !hasExpandBody) {
    return (
      <div className={toolRowSurfaceClass(collabTone)}>
        <div className="flex items-center gap-1.5 px-2 py-1.5 text-xs">{header}</div>
      </div>
    )
  }

  return (
    <div className={toolRowSurfaceClass(collabTone, true)}>
      <div
        className="flex items-center gap-1.5 px-2 py-1.5 text-xs"
        onClick={() => {
          setExpanded(!expanded)
          onExpandedChange?.(!expanded)
        }}
      >
        {header}
        <ChevronRight className={cn('ml-auto size-3 shrink-0 text-muted-foreground transition-transform duration-200', expanded && 'rotate-90')} />
      </div>
      <div
        className="grid transition-[grid-template-rows] duration-200 ease-out"
        style={{ gridTemplateRows: expanded ? '1fr' : '0fr' }}
      >
        <div className="overflow-hidden">
          {pendingDetails != null && <div className="border-t border-border/40 px-2 py-2 text-xs">{pendingDetails}</div>}
          {pendingDetails == null && inboxMessages.length > 0 && (
            <div className="space-y-2 border-t border-border/40 px-2 py-2 text-xs">
              {inboxMessages.map((msg, index) => (
                <div
                  key={`${msg.fromSessionId ?? msg.toSessionId ?? msg.from ?? msg.to ?? 'msg'}-${index}`}
                  className={cn(
                    'space-y-1',
                    index > 0 && 'border-t border-border/30 pt-2',
                  )}
                >
                  {msg.to && (
                    <div className="flex items-center gap-2">
                      <span className="w-12 shrink-0 text-muted-foreground">
                        {t('chat.toolBlock.collab.fields.to')}
                      </span>
                      <PeerTitle sessionId={msg.toSessionId} title={msg.to} className="font-medium text-foreground" />
                    </div>
                  )}
                  {msg.from && (
                    <div className="flex items-center gap-2">
                      <span className="w-12 shrink-0 text-muted-foreground">
                        {t('chat.toolBlock.collab.fields.from')}
                      </span>
                      <PeerTitle sessionId={msg.fromSessionId} title={msg.from} className="font-medium text-foreground" />
                    </div>
                  )}
                  {msg.content ? (
                    <CollabMessageBody content={msg.content} renderMarkdown={renderMarkdown} />
                  ) : null}
                </div>
              ))}
            </div>
          )}
          {pendingDetails == null && detailRows.length > 0 && (
            <div className="space-y-1 border-t border-border/40 px-2 py-2 text-xs">
              {detailRows.map((row) => (
                <div key={`${row.label}:${row.value.slice(0, 24)}`} className="flex items-baseline gap-2">
                  <span className="w-24 shrink-0 text-muted-foreground">{row.label}</span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-foreground">{row.value}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
