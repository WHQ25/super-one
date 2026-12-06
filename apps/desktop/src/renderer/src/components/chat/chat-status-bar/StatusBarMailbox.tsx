import { useEffect, useState } from 'react'
import { Inbox } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@superone/ui/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import type { CollaborationMailboxMessage } from '@superone/shared/collaboration-mailbox'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { useEnvironmentServes } from '@/hooks/use-environment-serves'
import { callSession } from '@/lib/session-client'
import { CopyableMarkdown } from '../markdown/CopyableMarkdown'

const NODE_MAILBOX = 'session.collaborationMailbox.list'

/**
 * Unread collaboration mail of a session. A node session's mail sits on its
 * node, except for channels this desktop holds (a child it spawned there), so
 * both are read and merged.
 */
export function StatusBarMailbox({ sessionId, projectPath }: { sessionId: string | null; projectPath?: string | null }) {
  const { t } = useTranslation()
  const remoteProject = projectPath && parseRemoteProjectKey(projectPath) ? projectPath : null
  const servesNodeMailbox = useEnvironmentServes(remoteProject, NODE_MAILBOX)
  const nodeProject = servesNodeMailbox ? remoteProject : null
  const [state, setState] = useState<{ sessionId: string; messages: CollaborationMailboxMessage[] } | null>(null)
  const [open, setOpen] = useState(false)
  // Another session (or mailbox host) starts closed, during render.
  const [openFor, setOpenFor] = useState([sessionId, nodeProject])
  if (openFor[0] !== sessionId || openFor[1] !== nodeProject) {
    setOpenFor([sessionId, nodeProject])
    setOpen(false)
  }

  useEffect(() => {
    if (!sessionId) return
    let disposed = false
    let version = 0
    const refresh = async (): Promise<void> => {
      const request = ++version
      try {
        const [local, node] = await Promise.all([
          window.app.collaborationMailbox.list(sessionId),
          nodeProject
            ? callSession(nodeProject, sessionId, NODE_MAILBOX, {}).catch((error: unknown) => {
              console.warn('[StatusBarMailbox] Failed to load node mailbox', error)
              return []
            })
            : [],
        ])
        if (disposed || request !== version) return
        const messages = mergeMailboxes(local, node)
        setState({ sessionId, messages })
        if (messages.length === 0) setOpen(false)
      } catch (error) {
        console.warn('[StatusBarMailbox] Failed to load mailbox', error)
      }
    }
    const unsubscribe = window.app.collaborationMailbox.onChanged((changedSessionId) => {
      if (changedSessionId === null || changedSessionId === sessionId) void refresh()
    })
    void refresh()
    return () => { disposed = true; unsubscribe() }
  }, [sessionId, nodeProject])

  const messages = state?.sessionId === sessionId ? state.messages : []
  if (messages.length === 0) return null

  const label = t('chat.collaboration.mailboxReady')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="xs" aria-label={`${label} (${messages.length})`}>
          <Inbox data-icon="inline-start" />
          <span>{messages.length}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-96 max-w-[calc(100vw-2rem)] p-0" aria-label={label}>
        <div className="px-3 py-2 text-sm font-medium">{label} ({messages.length})</div>
        <div className="max-h-80 overflow-y-auto overscroll-contain">
          {messages.map((message) => (
            <div key={message.id}>
              <article className="flex flex-col gap-2 p-3">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate" title={message.fromTitle}>{message.fromTitle}</span>
                  <time className="shrink-0" dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>
                    {new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </time>
                </div>
                <div className="min-w-0 break-words text-sm">
                  <CopyableMarkdown text={message.content} isStreaming={false} />
                </div>
              </article>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function mergeMailboxes(local: CollaborationMailboxMessage[], node: CollaborationMailboxMessage[]): CollaborationMailboxMessage[] {
  if (node.length === 0) return local
  const byId = new Map([...local, ...node].map((message) => [message.id, message]))
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}
