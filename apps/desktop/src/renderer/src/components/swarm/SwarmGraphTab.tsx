import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight, Maximize2, Minus, Pause, Play, Plus, SkipBack, SkipForward } from 'lucide-react'
import { Streamdown } from 'streamdown'
import type { SwarmBoardSnapshot } from '@superone/shared/swarm-board-types'
import { cn } from '@superone/ui/lib/utils'
import {
  streamdownComponents,
  streamdownControls,
  streamdownLinkSafety,
  streamdownPlugins,
  streamdownRehypePlugins,
} from '@/components/chat/chat-shared'
import { SwarmGraphCanvas, type GraphMode } from './SwarmGraphCanvas'
import {
  buildReplayHiveWorkspaces,
  computeHiveLayout,
  getBornWorkers,
} from './swarm-graph-utils'

interface SwarmGraphTabProps {
  snapshot: SwarmBoardSnapshot
  memberColorMap?: Record<string, number>
}

type PlaybackSpeed = 0.5 | 1 | 2

export function SwarmGraphTab({ snapshot, memberColorMap = {} }: SwarmGraphTabProps) {
  const { t } = useTranslation()
  const [mode, setMode] = useState<GraphMode>('hive')
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<PlaybackSpeed>(1)
  const [replayCursor, setReplayCursor] = useState<number | null>(null)
  const [zoom, setZoom] = useState(1)
  const totalPosts = snapshot.messages.length

  // A different swarm session starts from the live frame. Adjusting during
  // render keeps the reset out of an effect, and leaves a paused cursor pinned
  // when the same session receives new posts.
  const [playbackSessionId, setPlaybackSessionId] = useState(snapshot.sessionId)
  if (playbackSessionId !== snapshot.sessionId) {
    setPlaybackSessionId(snapshot.sessionId)
    setPlaying(false)
    setReplayCursor(null)
    setZoom(1)
  }

  useEffect(() => {
    if (!playing || totalPosts === 0) return
    const ms = speed === 2 ? 450 : speed === 0.5 ? 1600 : 900
    const timer = setInterval(() => {
      setReplayCursor((prev) => {
        const current = prev === null ? 0 : prev
        const next = current + 1
        if (next >= totalPosts) {
          setPlaying(false)
          return null
        }
        return next
      })
    }, ms)
    return () => clearInterval(timer)
  }, [playing, speed, totalPosts])

  const effectiveCursor = replayCursor === null ? totalPosts : Math.min(replayCursor, totalPosts)
  const isAtLive = replayCursor === null || effectiveCursor >= totalPosts
  const visibleMessages = useMemo(
    () => snapshot.messages.slice(0, effectiveCursor),
    [snapshot.messages, effectiveCursor],
  )
  const latestMessage = visibleMessages[visibleMessages.length - 1]

  const membersByName = useMemo(
    () => new Map(snapshot.members.map((m) => [m.name, m])),
    [snapshot.members],
  )

  const otherLabel = t('swarmBoard.graph.other')
  const {
    workspaces: hiveWorkspaces,
    doneTasks,
    totalTasks,
    allWorkerNames,
  } = useMemo(
    () => buildReplayHiveWorkspaces(snapshot, visibleMessages, membersByName, otherLabel),
    [snapshot, visibleMessages, membersByName, otherLabel],
  )

  const bornWorkers = useMemo(
    () => getBornWorkers(visibleMessages, allWorkerNames),
    [visibleMessages, allWorkerNames],
  )

  const hiveLayout = useMemo(() => computeHiveLayout(hiveWorkspaces), [hiveWorkspaces])

  const hiveViewBox = useMemo(() => {
    const { minX, minY, width, height } = hiveLayout.viewBox
    return `${minX.toFixed(1)} ${minY.toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)}`
  }, [hiveLayout])

  const mentionNodes = useMemo(() => {
    const hasCoordinator =
      snapshot.members.some((m) => m.role === 'coordinator') ||
      snapshot.messages.some((m) => m.agent === 'coordinator' || m.mentions.includes('coordinator'))
    const cx = 240
    const cy = 175
    const radius = allWorkerNames.length > 8 ? 135 : 115
    const nodes: Array<{ name: string; x: number; y: number }> = []
    if (hasCoordinator) nodes.push({ name: 'coordinator', x: cx, y: cy })
    allWorkerNames.forEach((name, idx) => {
      const angle = (2 * Math.PI * idx) / Math.max(1, allWorkerNames.length) - Math.PI / 2
      nodes.push({
        name,
        x: cx + radius * Math.cos(angle),
        y: cy + radius * Math.sin(angle),
      })
    })
    return nodes
  }, [snapshot.members, snapshot.messages, allWorkerNames])

  const mentionNodeMap = useMemo(
    () => new Map(mentionNodes.map((n) => [n.name, n])),
    [mentionNodes],
  )

  const cycleSpeed = () => {
    setSpeed((s) => (s === 0.5 ? 1 : s === 1 ? 2 : 0.5))
  }

  const showZoomControls = mode === 'hive' && (hiveWorkspaces.length > 6 || zoom > 1)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 border-b border-border/60 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-0.5 text-muted-foreground">
            <button
              type="button"
              onClick={() => { setPlaying(false); setReplayCursor(0) }}
              className="rounded p-1 hover:bg-muted hover:text-foreground"
              aria-label="First"
            >
              <SkipBack className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => { setPlaying(false); setReplayCursor(Math.max(0, effectiveCursor - 1)) }}
              className="rounded p-1 hover:bg-muted hover:text-foreground"
              aria-label="Previous"
            >
              <ChevronLeft className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (playing) {
                  setPlaying(false)
                  return
                }
                if (replayCursor === null || effectiveCursor >= totalPosts) {
                  setReplayCursor(0)
                }
                setPlaying(true)
              }}
              className="rounded p-1 text-foreground hover:bg-muted"
              aria-label={playing ? 'Pause' : 'Play'}
            >
              {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => {
                const next = Math.min(totalPosts, effectiveCursor + 1)
                setPlaying(false)
                setReplayCursor(next >= totalPosts ? null : next)
              }}
              className="rounded p-1 hover:bg-muted hover:text-foreground"
              aria-label="Next"
            >
              <ChevronRight className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => { setPlaying(false); setReplayCursor(null) }}
              className="rounded p-1 hover:bg-muted hover:text-foreground"
              aria-label="Latest"
            >
              <SkipForward className="size-3.5" />
            </button>
          </div>

          <input
            type="range"
            min={0}
            max={totalPosts}
            disabled={totalPosts === 0}
            value={effectiveCursor}
            onChange={(e) => {
              const next = Number(e.target.value)
              setPlaying(false)
              setReplayCursor(next >= totalPosts ? null : next)
            }}
            className="h-1 flex-1 accent-foreground"
          />

          <button
            type="button"
            onClick={() => { setPlaying(false); setReplayCursor(null) }}
            className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            <span
              className={cn(
                'size-1.5 rounded-full',
                isAtLive && snapshot.isLive ? 'bg-emerald-500' : isAtLive ? 'bg-emerald-500/70' : 'bg-muted-foreground',
              )}
            />
            {t('swarmBoard.live')}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">
            {effectiveCursor} of {totalPosts}
            {latestMessage ? ` · #${latestMessage.seq}` : ''}
            {latestMessage?.time ? ` at ${latestMessage.time.split(' ')[1] ?? latestMessage.time}` : ''}
          </span>

          <div className="flex items-center gap-2">
            {showZoomControls && (
              <div className="flex items-center rounded-md border border-border/70">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(1, Number((z - 0.35).toFixed(2))))}
                  disabled={zoom <= 1}
                  className="p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                  aria-label="Zoom out"
                >
                  <Minus className="size-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  disabled={zoom <= 1}
                  className="border-x border-border/70 p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                  aria-label="Fit"
                >
                  <Maximize2 className="size-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(3, Number((z + 0.35).toFixed(2))))}
                  disabled={zoom >= 3}
                  className="p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                  aria-label="Zoom in"
                >
                  <Plus className="size-3" />
                </button>
              </div>
            )}

            <div className="flex rounded-lg border border-border/70 bg-muted/40 p-0.5">
              <button
                type="button"
                onClick={() => setMode('hive')}
                className={cn(
                  'rounded-md px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                  mode === 'hive' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t('swarmBoard.graph.hive')}
              </button>
              <button
                type="button"
                onClick={() => setMode('mentions')}
                className={cn(
                  'rounded-md px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                  mode === 'mentions' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t('swarmBoard.graph.mentions')}
              </button>
            </div>

            <button
              type="button"
              onClick={cycleSpeed}
              className="rounded-md border border-border/70 px-2 py-0.5 font-mono text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {speed}x
            </button>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <SwarmGraphCanvas
          mode={mode}
          zoom={zoom}
          hiveViewBox={hiveViewBox}
          hiveWorkspaces={hiveWorkspaces}
          hiveLayout={hiveLayout}
          mentionNodes={mentionNodes}
          mentionNodeMap={mentionNodeMap}
          visibleMessages={visibleMessages}
          latestMessage={latestMessage}
          membersByName={membersByName}
          memberColorMap={memberColorMap}
          allWorkerNames={allWorkerNames}
          bornWorkers={bornWorkers}
          isAtLive={isAtLive}
          doneTasks={doneTasks}
          totalTasks={totalTasks}
        />

        <div className="mt-2 flex flex-wrap items-center gap-4 border-t border-border/50 pt-2.5 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-3 bg-emerald-500" />
            {t('swarmBoard.graph.tasksDoneLegend')}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-3 bg-blue-400" />
            {t('swarmBoard.graph.messageSentLegend')}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-3 border-t border-dashed border-muted-foreground" />
            {t('swarmBoard.graph.waitingOnLegend')}
          </span>
        </div>

        {latestMessage && (
          <div className="mt-3 rounded-xl border border-border/60 bg-card/40 p-3 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-foreground">{latestMessage.agent}</span>
              {latestMessage.mentions.length > 0 && (
                <>
                  <span className="text-muted-foreground">→</span>
                  <span className="truncate text-muted-foreground">
                    {latestMessage.mentions.map((m) => `@${m}`).join(' ')}
                  </span>
                </>
              )}
              {latestMessage.time && (
                <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground">
                  {latestMessage.time.split(' ')[1] ?? latestMessage.time}
                </span>
              )}
            </div>
            <div className="mt-1.5 text-xs leading-relaxed text-foreground/90">
              <Streamdown
                className="chat-md text-xs"
                plugins={streamdownPlugins}
                rehypePlugins={streamdownRehypePlugins}
                components={streamdownComponents}
                controls={streamdownControls}
                linkSafety={streamdownLinkSafety}
              >
                {latestMessage.text}
              </Streamdown>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
