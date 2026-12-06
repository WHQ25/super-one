import { useMemo, useRef, type RefObject } from 'react'
import { SessionScopeProvider, markPaneTouched, type SessionScope } from '@/stores/chat'
import { ChatContent } from '@/components/chat/transcript/ChatContent'
import { useChatScroll } from '@/hooks/useChatScroll'
import { usePaneHarnessTheme } from '@/hooks/useHarnessTheme'
import { cn } from '@superone/ui/lib/utils'
import { SessionPaneForeground } from '@/stores/chat-store/session-scope'

interface SessionPaneProps {
  scope?: SessionScope
  className?: string
  foreground?: boolean
}

function SessionPaneBody({ className, rootRef, foreground, scope }: { className?: string; rootRef?: RefObject<HTMLDivElement | null>; foreground: boolean; scope?: SessionScope }) {
  const scrollViewportRef = useRef<HTMLDivElement>(null)
  const { showScrollButton, scrollToBottom, stopAutoScroll } = useChatScroll({ scrollViewportRef })
  return (
    // The scope is mirrored onto the DOM so handlers that cannot sit inside the
    // React context — the window-level keyboard shortcuts — can still tell which
    // pane the user is in by walking up from the event target.
    <div
      ref={rootRef}
      data-scope-project={scope?.projectPath}
      data-scope-session={scope?.sessionId}
      // Capture phase, and both events: the pointer-down or focus that lands on a
      // popover trigger happens inside this subtree, before the popover portals
      // its content out of it. That is what leaves the tracker correct for a
      // shortcut fired while focus sits in the portal.
      onPointerDownCapture={() => markPaneTouched(scope ?? null)}
      onFocusCapture={() => markPaneTouched(scope ?? null)}
      className={cn('@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden', className)}
    >
      <ChatContent scrollViewportRef={scrollViewportRef} showScrollButton={showScrollButton} scrollToBottom={scrollToBottom} stopAutoScroll={stopAutoScroll} foreground={foreground} />
    </div>
  )
}

function ScopedSessionPaneBody({ className, foreground, scope }: { className?: string; foreground: boolean; scope: SessionScope }) {
  const rootRef = useRef<HTMLDivElement>(null)
  usePaneHarnessTheme(rootRef)
  return <SessionPaneBody className={className} rootRef={rootRef} foreground={foreground} scope={scope} />
}

export function SessionPane({ scope, className, foreground = true }: SessionPaneProps) {
  const projectPath = scope?.projectPath
  const sessionId = scope?.sessionId
  const plainSession = scope?.plainSession
  const preferVoiceView = scope?.preferVoiceView
  const readOnly = scope?.readOnly
  const value = useMemo(
    () => (projectPath !== undefined && sessionId !== undefined ? {
      projectPath,
      sessionId,
      ...(plainSession ? { plainSession: true } : {}),
      ...(preferVoiceView ? { preferVoiceView: true } : {}),
      ...(readOnly ? { readOnly: true } : {}),
    } : null),
    [projectPath, sessionId, plainSession, preferVoiceView, readOnly],
  )
  return (
    <SessionPaneForeground.Provider value={foreground}>
      {value ? (
        <SessionScopeProvider value={value}>
          <ScopedSessionPaneBody className={className} foreground={foreground} scope={value} />
        </SessionScopeProvider>
      ) : <SessionPaneBody className={className} foreground={foreground} />}
    </SessionPaneForeground.Provider>
  )
}
