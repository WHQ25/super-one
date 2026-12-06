import { useEffect, useMemo, useRef, useState, type ComponentProps, type DragEvent, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, Ellipsis, FolderOpen, ImagePlus, Maximize2, MessageSquarePlus, MicVocal, Minimize2, Music, Pause, Play, Save, Volume1, Volume2, VolumeX } from 'lucide-react'
import { toast } from 'sonner'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { cn } from '@superone/ui/lib/utils'
import { formatClockDuration } from '@superone/chat-view/presenters/duration-format'
import { AdaptiveContextMenu } from '@/components/AdaptiveContextMenu'
import type { AdaptiveMenuEntry } from '@/lib/native-context-menu'
import { hasTextSelection } from '@/lib/file-link'
import { useAppStore, selectEffectiveProjectRoot } from '@/stores/app'
import { chatInputAPI } from '../composer/chat-input-api'
import { toMentionPath } from '../chat-input-utils'
import { mediaFileName, readAudioDetails, type AudioDetails, type Lyrics } from './audio-metadata'

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]

interface PlaybackState {
  playing: boolean
  currentTime: number
  duration: number
  volume: number
  muted: boolean
  rate: number
}

const MEDIA_EVENTS = ['play', 'pause', 'ended', 'timeupdate', 'durationchange', 'loadedmetadata', 'volumechange', 'ratechange', 'emptied'] as const

function readPlayback(el: HTMLMediaElement): PlaybackState {
  return {
    playing: !el.paused && !el.ended,
    currentTime: el.currentTime,
    duration: Number.isFinite(el.duration) ? el.duration : 0,
    volume: el.volume,
    muted: el.muted,
    rate: el.playbackRate,
  }
}

/** Mirror the element's own state; the element stays the single source of truth. */
function usePlayback(ref: RefObject<HTMLMediaElement | null>): PlaybackState {
  const [state, setState] = useState<PlaybackState>({ playing: false, currentTime: 0, duration: 0, volume: 1, muted: false, rate: 1 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const sync = () => setState(readPlayback(el))
    sync()
    for (const name of MEDIA_EVENTS) el.addEventListener(name, sync)
    return () => {
      for (const name of MEDIA_EVENTS) el.removeEventListener(name, sync)
    }
  }, [ref])
  return state
}

function togglePlay(el: HTMLMediaElement | null) {
  if (!el) return
  if (el.paused || el.ended) void el.play().catch(() => {})
  else el.pause()
}

/** A thin track + fill with a native range on top, so keyboard and pointer seeking stay native. */
function MediaRange({ value, max, label, disabled, onChange, className, vertical = false }: {
  value: number
  max: number
  label: string
  disabled?: boolean
  onChange: (value: number) => void
  className?: string
  vertical?: boolean
}) {
  const percent = max > 0 ? Math.min(100, (value / max) * 100) : 0
  return (
    <span className={cn('group/range relative flex min-w-0 items-center', vertical ? 'w-4 justify-center' : 'h-4', className)}>
      <span className={cn(
        'pointer-events-none absolute overflow-hidden rounded-full bg-foreground/15',
        vertical ? 'inset-y-0 flex w-1 flex-col justify-end' : 'inset-x-0 h-1',
      )}>
        <span className={cn('block bg-foreground/80', vertical ? 'w-full' : 'h-full')} style={vertical ? { height: `${percent}%` } : { width: `${percent}%` }} />
      </span>
      <input
        type="range"
        min={0}
        max={max || 1}
        step="any"
        value={value}
        disabled={disabled}
        aria-label={label}
        aria-orientation={vertical ? 'vertical' : undefined}
        onChange={(e) => onChange(Number(e.target.value))}
        className={cn(`absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent outline-none disabled:cursor-default
                   [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full
                   [&::-webkit-slider-thumb]:bg-foreground [&::-webkit-slider-thumb]:opacity-0 [&::-webkit-slider-thumb]:shadow
                   [&::-webkit-slider-thumb]:transition-opacity group-hover/range:[&::-webkit-slider-thumb]:opacity-100
                   focus-visible:[&::-webkit-slider-thumb]:opacity-100 disabled:[&::-webkit-slider-thumb]:hidden`,
          vertical && '[direction:rtl] [writing-mode:vertical-lr]',
        )}
      />
    </span>
  )
}

function VolumeControl({ mediaRef, state, vertical }: { mediaRef: RefObject<HTMLMediaElement | null>; state: PlaybackState; vertical: boolean }) {
  const { t } = useTranslation()
  const silent = state.muted || state.volume === 0
  const Icon = silent ? VolumeX : state.volume < 0.5 ? Volume1 : Volume2
  return (
    <span className={cn('group/volume flex items-center', vertical && 'relative')}>
      <IconButton
        size="md"
        tooltip={silent ? t('mediaPlayer.unmute') : t('mediaPlayer.mute')}
        tooltipSide={vertical ? 'bottom' : 'top'}
        onClick={() => {
          const el = mediaRef.current
          if (!el) return
          // Unmuting at zero volume would stay silent; restore an audible level.
          if (silent && el.volume === 0) el.volume = 1
          el.muted = !silent
        }}
      >
        <Icon />
      </IconButton>
      <span className={vertical
        ? 'invisible absolute bottom-full left-1/2 z-10 -translate-x-1/2 pb-1 group-hover/volume:visible group-focus-within/volume:visible'
        : 'w-0 overflow-hidden transition-[width] duration-150 group-hover/volume:w-16 group-focus-within/volume:w-16'
      }>
        <span className={vertical ? 'flex rounded-lg border border-border bg-popover px-1.5 py-2 shadow-sm' : 'contents'}>
          <MediaRange
            className={vertical ? 'h-16' : 'mx-1 w-14'}
            vertical={vertical}
            label={t('mediaPlayer.volume')}
            value={state.muted ? 0 : state.volume}
            max={1}
            onChange={(v) => {
              const el = mediaRef.current
              if (!el) return
              el.volume = v
              el.muted = v === 0
            }}
          />
        </span>
      </span>
    </span>
  )
}

interface MediaControlsProps {
  mediaRef: RefObject<HTMLMediaElement | null>
  state: PlaybackState
  /** Fullscreen target; omitted for audio. */
  root?: RefObject<HTMLElement | null>
  fullscreen?: boolean
  verticalVolume?: boolean
  /** Player-specific buttons, placed before the options menu. */
  extra?: ReactNode
  /**
   * The clock and buttons are player chrome. A text selection that crosses
   * the player quotes `data-copy-text` on the root, not this readout.
   */
  selectionChrome?: boolean
  className?: string
}

function MediaControls({ mediaRef, state, root, fullscreen = false, verticalVolume = false, extra, selectionChrome = false, className }: MediaControlsProps) {
  const { t } = useTranslation()
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void root?.current?.requestFullscreen()
  }

  return (
    <span
      data-media-player-chrome={selectionChrome ? '' : undefined}
      className={cn('flex items-center gap-1.5', selectionChrome && 'select-none', className)}
    >
      <IconButton size="md" tooltip={state.playing ? t('mediaPlayer.pause') : t('mediaPlayer.play')} onClick={() => togglePlay(mediaRef.current)}>
        {state.playing ? <Pause /> : <Play />}
      </IconButton>
      <VolumeControl mediaRef={mediaRef} state={state} vertical={verticalVolume} />
      <MediaRange
        className="mx-1 flex-1"
        label={t('mediaPlayer.seek')}
        value={state.currentTime}
        max={state.duration}
        disabled={!state.duration}
        onChange={(v) => {
          if (mediaRef.current) mediaRef.current.currentTime = v
        }}
      />
      <span className="shrink-0 px-1 text-xs tabular-nums text-muted-foreground">
        {formatClockDuration(state.currentTime * 1000)} / {formatClockDuration(state.duration * 1000)}
      </span>
      {extra}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <IconButton size="md" tooltip={t('mediaPlayer.moreOptions')}>
            <Ellipsis />
          </IconButton>
        </DropdownMenuTrigger>
        {/* Portaled into the player in fullscreen: only the fullscreen element's subtree paints. */}
        <DropdownMenuContent align="end" side="top" container={fullscreen ? root?.current : undefined} data-media-player-control>
          <DropdownMenuLabel className="text-xs text-muted-foreground">{t('mediaPlayer.playbackSpeed')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={String(state.rate)}
            onValueChange={(v) => {
              if (mediaRef.current) mediaRef.current.playbackRate = Number(v)
            }}
          >
            {PLAYBACK_RATES.map((rate) => (
              <DropdownMenuRadioItem key={rate} value={String(rate)}>
                {rate === 1 ? t('mediaPlayer.normalSpeed') : `${rate}×`}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {root && (
        <IconButton
          size="md"
          tooltip={fullscreen ? t('mediaPlayer.exitFullscreen') : t('mediaPlayer.enterFullscreen')}
          onClick={toggleFullscreen}
        >
          {fullscreen ? <Minimize2 /> : <Maximize2 />}
        </IconButton>
      )}
    </span>
  )
}

function fileBasename(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return slash >= 0 ? path.slice(slash + 1) : path
}

/** The markdown a reply selection quotes for this video. Paths with spaces stay bracketed. */
export function videoSelectionMarkdown(alt: string | undefined, filePath: string): string {
  const dest = /[\s()]/.test(filePath) ? `<${filePath}>` : filePath
  return `![${(alt ?? '').replace(/\r?\n/g, ' ')}](${dest})`
}

function formatFrameTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const secs = (safe % 60).toFixed(2).padStart(5, '0')
  const pad = (n: number) => String(n).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${secs}` : `${minutes}:${secs}`
}

function frameFileName(filePath: string, currentTime: number): string {
  const base = fileBasename(filePath)
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const safeTime = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime.toFixed(2) : '0.00'
  return `${stem}-frame-${safeTime}s.png`
}

function captureVideoFrame(video: HTMLVideoElement): string | null {
  if (video.videoWidth <= 0 || video.videoHeight <= 0) return null
  try {
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const dataUrl = canvas.toDataURL('image/png')
    return dataUrl.split(',')[1] || null
  } catch {
    return null
  }
}

/** Same file actions as a chat image, plus copying the path a video can actually be pasted as. */
function useVideoFileMenu(filePath: string | undefined, videoRef: RefObject<HTMLVideoElement | null>): AdaptiveMenuEntry[] {
  const { t } = useTranslation()
  if (!filePath) return []
  const saveAs = async () => {
    const defaultDir = useAppStore.getState().currentFolder ?? undefined
    const res = await window.app.saveFileAs(filePath, fileBasename(filePath), defaultDir)
    if (res.ok) toast.success(t('chat.image.savedAs', { path: res.savedPath }))
    else if (!res.canceled) toast.error(t('chat.image.saveAsFailed', { error: res.error ?? '' }))
  }
  const addFrameToChat = async () => {
    const video = videoRef.current
    const base64 = video ? captureVideoFrame(video) : null
    if (!video || !base64) {
      toast.error(t('mediaPlayer.frameCaptureFailed'))
      return
    }
    const currentTime = video.currentTime
    const duration = video.duration
    const width = video.videoWidth
    const height = video.videoHeight
    const root = selectEffectiveProjectRoot(useAppStore.getState())
    const mentionPath = toMentionPath(filePath, root)
    const currentLabel = formatFrameTimestamp(currentTime)
    const timeLabel = Number.isFinite(duration) && duration > 0
      ? `${currentLabel} / ${formatFrameTimestamp(duration)}`
      : currentLabel
    const meta = await window.app.getVideoFrameInfo?.(filePath, currentTime).catch(() => null)
    const details: string[] = []
    if (meta?.frameNumber) {
      details.push(meta.totalFrames ? `frame ${meta.frameNumber}/${meta.totalFrames}` : `frame ${meta.frameNumber}`)
    }
    if (meta?.fps) {
      details.push(`${Number(meta.fps.toFixed(2))}fps`)
    }
    details.push(`${width}×${height}`)
    const frameInfo = `Video frame: ${mentionPath} @ ${timeLabel}, ${details.join(', ')}`
    await chatInputAPI.addImageFromBase64?.(base64, 'image/png', frameFileName(filePath, currentTime), frameInfo)
  }
  return [
    {
      kind: 'item',
      id: 'copyPath',
      label: t('sidebar.contextMenu.copyPath'),
      icon: Copy,
      onSelect: () => {
        // The native menu closes with the document unfocused, so the page clipboard rejects the write.
        void window.app.clipboardWrite(filePath).then(
          () => toast.success(t('mediaPlayer.pathCopied')),
          (error: unknown) => toast.error(t('chat.image.copyFailed', { error: String(error) })),
        )
      },
    },
    { kind: 'item', id: 'saveAs', label: t('chat.image.saveAs'), icon: Save, onSelect: () => { void saveAs() } },
    {
      kind: 'item',
      id: 'addToChat',
      label: t('chat.image.addToChat'),
      icon: MessageSquarePlus,
      onSelect: () => {
        const root = selectEffectiveProjectRoot(useAppStore.getState())
        chatInputAPI.insertMention?.('file', toMentionPath(filePath, root), fileBasename(filePath))
      },
    },
    {
      kind: 'item',
      id: 'addFrameToChat',
      label: t('mediaPlayer.addFrameToChat'),
      icon: ImagePlus,
      onSelect: () => { void addFrameToChat() },
    },
    { kind: 'item', id: 'openFolder', label: t('chat.image.openFolder'), icon: FolderOpen, onSelect: () => { void window.app.revealFile(filePath) } },
  ]
}

/** Hand the clip to the OS as a file. The click the browser synthesizes afterwards must not toggle play. */
function beginVideoFileDrag(filePath: string, event: DragEvent<HTMLElement>, onEnd: () => void) {
  event.preventDefault()
  window.app.startDrag([filePath])
  const mark = () => {
    onEnd()
    document.removeEventListener('mouseup', mark)
    document.removeEventListener('dragend', mark)
  }
  document.addEventListener('mouseup', mark)
  document.addEventListener('dragend', mark)
}

/**
 * Shared video player: centered with the controls on a bar beneath it.
 * Rendered with spans because `![…](clip.mp4)` lands inside a `<p>`.
 */
interface MarkdownVideoPlayerProps extends Omit<ComponentProps<'video'>, 'src'> {
  src?: string
  /** Fit the video and control bar inside a file preview's bounded stage. */
  fitToContainer?: boolean
  showPlayOverlay?: boolean
  allowFullscreen?: boolean
  /** Local file for the context menu and for dragging the clip out. */
  filePath?: string
  /** Markdown a reply selection quotes instead of the player chrome. */
  copyText?: string
}

export function MarkdownVideoPlayer({ className, style, controls: _controls, fitToContainer = false, showPlayOverlay = false, allowFullscreen = true, filePath, copyText, crossOrigin, ...props }: MarkdownVideoPlayerProps) {
  const { t } = useTranslation()
  const rootRef = useRef<HTMLSpanElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const dragEndRef = useRef(0)
  const playback = usePlayback(videoRef)
  const menu = useVideoFileMenu(filePath, videoRef)
  const [fullscreen, setFullscreen] = useState(false)
  const bounded = fitToContainer || fullscreen

  useEffect(() => {
    const sync = () => setFullscreen(document.fullscreenElement === rootRef.current)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])

  const player = (
    <span
      ref={rootRef}
      data-slot="markdown-video"
      data-copy-text={copyText}
      data-selection-fill={copyText ? '' : undefined}
      data-selection-atomic={copyText ? '' : undefined}
      className={cn('my-3 flex w-full flex-col', bounded && 'my-0 h-full min-h-0', fullscreen && 'bg-background', className)}
    >
      <span className={cn('relative flex justify-center', bounded && 'min-h-0 flex-1 items-center', fullscreen && 'bg-black')}>
        <video
          ref={videoRef}
          preload="metadata"
          crossOrigin={crossOrigin ?? (filePath ? 'anonymous' : undefined)}
          {...props}
          draggable={Boolean(filePath)}
          style={style}
          onDragStart={filePath ? (event) => beginVideoFileDrag(filePath, event, () => { dragEndRef.current = Date.now() }) : undefined}
          onClick={() => {
            if (Date.now() - dragEndRef.current < 200) return
            togglePlay(videoRef.current)
          }}
          onDoubleClick={() => {
            if (!allowFullscreen) return
            if (document.fullscreenElement) void document.exitFullscreen()
            else void rootRef.current?.requestFullscreen()
          }}
          className={cn(
            'block max-w-full cursor-pointer bg-black',
            bounded ? 'size-full object-contain' : 'max-h-[32rem]',
            !fullscreen && 'rounded-lg',
          )}
        />
        {showPlayOverlay && !playback.playing && (
          <IconButton
            size="lg"
            tooltip={t('mediaPlayer.play')}
            className="absolute top-1/2 left-1/2 size-12 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/30 bg-black/70 text-white hover:bg-black/85 hover:text-white"
            onClick={() => togglePlay(videoRef.current)}
          >
            <Play className="fill-current" />
          </IconButton>
        )}
      </span>
      <MediaControls
        mediaRef={videoRef}
        state={playback}
        root={allowFullscreen ? rootRef : undefined}
        fullscreen={fullscreen}
        selectionChrome
        verticalVolume
        className={cn('mt-1.5 shrink-0 border-t border-border/60 pt-1.5', fullscreen && 'mt-0 px-3 py-2')}
      />
    </span>
  )

  // A text selection owns the right-click: that menu quotes the markdown.
  if (!filePath) return player
  return (
    <AdaptiveContextMenu
      items={menu}
      yieldWhen={hasTextSelection}
      onOpen={() => {
        const el = videoRef.current
        if (el && !el.paused && !el.ended) el.pause()
      }}
    >
      {player}
    </AdaptiveContextMenu>
  )
}

const NO_AUDIO_DETAILS: AudioDetails = { lyrics: null }

/** Tags, cover and lyrics, read once the audio has a playable source. */
function useAudioDetails(displaySrc: string | undefined, source: string | undefined): AudioDetails & { coverUrl?: string } {
  // Details belong to the source they were read from; another source has none until read.
  const [read, setRead] = useState<{ displaySrc: string; source: string | undefined; details: AudioDetails } | null>(null)
  const details = read && read.displaySrc === displaySrc && read.source === source ? read.details : NO_AUDIO_DETAILS
  useEffect(() => {
    if (!displaySrc) return
    const controller = new AbortController()
    void readAudioDetails(displaySrc, source, controller.signal).then((next) => {
      if (!controller.signal.aborted) setRead({ displaySrc, source, details: next })
    })
    return () => controller.abort()
  }, [displaySrc, source])
  const coverUrl = useMemo(() => (details.cover ? URL.createObjectURL(details.cover) : undefined), [details.cover])
  useEffect(() => () => { if (coverUrl) URL.revokeObjectURL(coverUrl) }, [coverUrl])
  return { ...details, coverUrl }
}

/** Synced lines follow playback and seek on click; plain lyrics just scroll. */
function LyricsPanel({ lyrics, media, currentTime }: { lyrics: Lyrics; media: RefObject<HTMLMediaElement | null>; currentTime: number }) {
  const scrollRef = useRef<HTMLSpanElement>(null)
  const lines = lyrics.kind === 'synced' ? lyrics.lines : null
  // Slightly ahead, so a line lights up as it is sung rather than after.
  const active = lines ? lines.findLastIndex((line) => line.time <= currentTime + 0.2) : -1

  useEffect(() => {
    const container = scrollRef.current
    const line = container?.querySelector<HTMLElement>(`[data-line="${active}"]`)
    if (!container || !line) return
    // Scroll the panel only — `scrollIntoView` would drag the whole chat along.
    container.scrollTo({ top: line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2, behavior: 'smooth' })
  }, [active])

  return (
    <span
      ref={scrollRef}
      data-slot="markdown-audio-lyrics"
      className="relative block max-h-48 overflow-y-auto border-t border-border/60 px-3 py-2 text-sm leading-relaxed"
    >
      {lyrics.kind === 'synced' ? (
        lyrics.lines.map((line, index) => (
          <button
            key={`${line.time}-${index}`}
            type="button"
            data-line={index}
            aria-current={index === active ? 'true' : undefined}
            onClick={() => {
              const el = media.current
              if (!el) return
              el.currentTime = line.time
              if (el.paused) void el.play().catch(() => {})
            }}
            className={cn(
              'block w-full cursor-pointer rounded px-1 py-0.5 text-left transition-colors hover:bg-muted',
              index === active ? 'font-medium text-foreground' : 'text-muted-foreground',
            )}
          >
            {line.text || '\u00a0'}
          </button>
        ))
      ) : (
        <span className="block whitespace-pre-wrap px-1 text-muted-foreground">{lyrics.text}</span>
      )}
    </span>
  )
}

interface MarkdownAudioPlayerProps extends ComponentProps<'audio'> {
  /** The original source, for the file name and a sibling `.lrc`; defaults to `src`. */
  source?: string
}

/**
 * Shared audio player: cover and title over the controls, with the file's lyrics
 * a toggle away. The file name stands in for a missing title.
 */
export function MarkdownAudioPlayer({ className, style: _style, controls: _controls, source, ...props }: MarkdownAudioPlayerProps) {
  const { t } = useTranslation()
  const audioRef = useRef<HTMLAudioElement>(null)
  const playback = usePlayback(audioRef)
  const [lyricsOpen, setLyricsOpen] = useState(false)
  const details = useAudioDetails(props.src, source ?? props.src)
  const fileName = mediaFileName(source ?? props.src)
  const title = details.title ?? fileName ?? t('mediaPlayer.untitledAudio')
  const subtitle = [details.artist, details.album].filter(Boolean).join(' · ')

  return (
    <span
      data-slot="markdown-audio"
      className={cn('my-2 flex w-full max-w-lg flex-col overflow-hidden rounded-lg border border-border bg-muted/40', className)}
    >
      <audio ref={audioRef} preload="metadata" {...props} className="hidden" />
      <span className="flex items-center gap-3 px-2.5 pt-2.5">
        <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-muted-foreground">
          {details.coverUrl ? <img src={details.coverUrl} alt="" className="size-full object-cover" /> : <Music className="size-5" />}
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium text-foreground" title={fileName ?? undefined}>{title}</span>
          {subtitle && <span className="truncate text-xs text-muted-foreground">{subtitle}</span>}
        </span>
      </span>
      <MediaControls
        mediaRef={audioRef}
        state={playback}
        className="px-1 py-1"
        extra={details.lyrics && (
          <IconButton
            size="md"
            aria-pressed={lyricsOpen}
            tooltip={lyricsOpen ? t('mediaPlayer.hideLyrics') : t('mediaPlayer.showLyrics')}
            className={cn(lyricsOpen && 'bg-muted text-foreground')}
            onClick={() => setLyricsOpen((open) => !open)}
          >
            <MicVocal />
          </IconButton>
        )}
      />
      {lyricsOpen && details.lyrics && <LyricsPanel lyrics={details.lyrics} media={audioRef} currentTime={playback.currentTime} />}
    </span>
  )
}
