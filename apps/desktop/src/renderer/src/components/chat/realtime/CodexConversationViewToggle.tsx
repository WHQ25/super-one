import { useEffect } from 'react'
import { ArrowLeftRight, AudioLines, MessageSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { useBackingAgentName } from './backing-agent-name'

interface CodexConversationViewToggleProps {
  sessionId: string
  enabled: boolean
  agentName?: string
  compact?: boolean
  fixedIcon?: boolean
}

export function CodexConversationViewToggle({
  sessionId,
  enabled,
  agentName,
  compact = false,
  fixedIcon = false,
}: CodexConversationViewToggleProps) {
  const { t } = useTranslation()
  const fallbackAgent = useBackingAgentName()
  const agent = agentName ?? fallbackAgent
  const view = useCodexRealtimeViewStore((state) => state.sessions[sessionId]?.view ?? 'realtime')
  const hasTimeline = useCodexRealtimeViewStore((state) => state.sessions[sessionId]?.hasTimeline ?? false)
  const setView = useCodexRealtimeViewStore((state) => state.setView)
  useEffect(() => {
    if (!enabled || !sessionId) return
    window.app?.trace?.('realtime.view', 'toggle', { visible: hasTimeline, view }, sessionId)
  }, [enabled, hasTimeline, sessionId, view])
  if (!enabled || !sessionId || !hasTimeline) return null

  const showingRealtime = view === 'realtime'
  const label = showingRealtime
    ? t('chat.realtimeVoice.showThread', { agent })
    : t('chat.realtimeVoice.showTimeline')
  return (
    <IconButton
      size="sm"
      tooltip={label}
      aria-pressed={showingRealtime}
      className={compact ? 'size-5 shrink-0 [&_svg:not([class*=size-])]:size-3' : undefined}
      onClick={(event) => {
        event.stopPropagation()
        setView(sessionId, showingRealtime ? 'thread' : 'realtime')
      }}
    >
      {fixedIcon ? <ArrowLeftRight /> : showingRealtime ? <MessageSquare className="size-[13px]" /> : <AudioLines />}
    </IconButton>
  )
}
