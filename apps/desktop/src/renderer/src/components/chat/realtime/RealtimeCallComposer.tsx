import { memo, useEffect, useMemo, useRef } from 'react'
import { AudioLines, Mic } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { EMPTY_CODEX_REALTIME_SESSION_VIEW, useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { useRealtimeCallStore, type RealtimeCallState } from '@/stores/realtime-call'
import { selectLiveVoiceCaptions, type LiveVoiceCaptions } from './codex-realtime-messages'
import { RealtimeCallIndicator } from './RealtimeCallIndicator'
import { RealtimeCallControls } from './RealtimeCallControls'

const EMPTY_LIVE_CAPTIONS: LiveVoiceCaptions = { user: null, assistant: null }

export const RealtimeCallComposer = memo(function RealtimeCallComposer({
  microphoneShortcutEnabled = true,
  showLiveCaptions = false,
  onPlayback,
  onStop,
}: {
  microphoneShortcutEnabled?: boolean
  showLiveCaptions?: boolean
  onPlayback?: () => void
  onStop?: () => void
}) {
  const liveState = useRealtimeCallStore(store => store.state)
  const callSessionId = useRealtimeCallStore(store => store.sessionId)
  const lastEngagedRef = useRef<RealtimeCallState>(liveState === 'idle' ? 'stopping' : liveState)
  if (liveState !== 'idle') lastEngagedRef.current = liveState
  const state = liveState === 'idle' ? lastEngagedRef.current : liveState
  const realtime = useCodexRealtimeViewStore((store) => (
    showLiveCaptions && callSessionId
      ? store.sessions[callSessionId] ?? EMPTY_CODEX_REALTIME_SESSION_VIEW
      : EMPTY_CODEX_REALTIME_SESSION_VIEW
  ))
  const captions = useMemo(
    () => (showLiveCaptions && liveState === 'active' ? selectLiveVoiceCaptions(realtime) : EMPTY_LIVE_CAPTIONS),
    [liveState, realtime, showLiveCaptions],
  )
  const hasCaptions = Boolean(captions.user || captions.assistant)
  const captionsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = captionsRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [captions.user?.text, captions.assistant?.text])

  return (
    <div className="flex flex-1 items-end justify-center px-3 pb-2 pt-1">
      <div
        data-testid="realtime-call-composer"
        data-call-state={state}
        className="flex w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-border bg-background"
      >
        {hasCaptions && (
          <div
            ref={captionsRef}
            data-testid="realtime-live-captions"
            aria-live="polite"
            className="max-h-28 space-y-1.5 overflow-y-auto border-b border-border/60 px-3.5 py-2.5 text-sm"
          >
            {captions.user && (
              <div
                data-caption-role="user"
                data-streaming={captions.user.streaming ? 'true' : 'false'}
                className="flex items-start gap-2"
              >
                <Mic
                  className={cn(
                    'mt-0.5 size-3.5 shrink-0',
                    captions.user.streaming ? 'text-primary' : 'text-muted-foreground/70',
                  )}
                  aria-hidden="true"
                />
                <p
                  className={cn(
                    'min-w-0 flex-1 whitespace-pre-wrap break-words text-xs leading-relaxed',
                    captions.user.streaming ? 'text-foreground' : 'text-muted-foreground',
                  )}
                >
                  {captions.user.text}
                </p>
              </div>
            )}
            {captions.assistant && (
              <div
                data-caption-role="assistant"
                data-streaming={captions.assistant.streaming ? 'true' : 'false'}
                className="flex items-start gap-2"
              >
                <AudioLines
                  className={cn(
                    'mt-0.5 size-3.5 shrink-0',
                    captions.assistant.streaming ? 'text-primary' : 'text-muted-foreground/70',
                  )}
                  aria-hidden="true"
                />
                <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                  {captions.assistant.text}
                </p>
              </div>
            )}
          </div>
        )}
        <div className="flex min-h-11 w-full items-center gap-1 px-2 py-1 @lg:gap-3 @lg:px-3">
          <RealtimeCallControls
            layout="composer"
            disabled={liveState !== 'active'}
            hangUpDisabled={liveState === 'stopping' || liveState === 'idle'}
            onPlayback={onPlayback}
            onStop={onStop}
            microphoneShortcutEnabled={microphoneShortcutEnabled}
          >
            <RealtimeCallIndicator frozenState={state} />
          </RealtimeCallControls>
        </div>
      </div>
    </div>
  )
})
