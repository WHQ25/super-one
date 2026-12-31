/**
 * Native widget templates — `widget_show({ template: '@native/…' })`.
 *
 * A normal widget ships its own HTML into an iframe. A native template instead asks the host to
 * render one of SuperOne's own surfaces, so agent-authored code can produce a result that looks and
 * behaves exactly like a built-in one (drag to Finder, viewer, download) rather than a lookalike
 * rebuilt inside the frame.
 *
 * The payload deliberately carries **already-built render items**: the host prepared them (bytes
 * written to disk, previews attached) before the result was returned, so the renderer only has to
 * hand them to the gallery it already mounts at the end of every turn.
 *
 * `parseNativeWidgetResult` is the **single** predicate behind both halves of the hide contract —
 * the tool row is hidden and the gallery collects the items from the same call, so the two can
 * never drift into either a double render or a blank turn.
 */
import type { AudioGenerationItem, ImageGenerationItem, VideoGenerationItem } from '../agent-types'
import { parseNativeViewSpec, type NativeViewSpec } from './native-view'

export const NATIVE_TEMPLATE_PREFIX = '@native/'

export const NATIVE_WIDGET_TYPES = ['add-to-gallery', 'files-previewer', 'media-gallery', 'before-after', 'image-gallery', 'video-gallery', 'view', 'task-suggestion'] as const
export type NativeWidgetType = (typeof NATIVE_WIDGET_TYPES)[number]

export const NATIVE_PRIMARY_TEMPLATE_IDS = ['@native/action/add-to-gallery', '@native/ui/files-previewer', '@native/ui/media-gallery', '@native/ui/before-after', '@native/ui/view', '@native/ui/task-suggestion'] as const

const TEMPLATE_ID_TO_NATIVE_TYPE: Record<string, NativeWidgetType> = {
  '@native/action/add-to-gallery': 'add-to-gallery',
  '@native/ui/files-previewer': 'files-previewer',
  '@native/ui/media-gallery': 'media-gallery',
  '@native/ui/before-after': 'before-after',
  '@native/ui/view': 'view',
  '@native/ui/task-suggestion': 'task-suggestion',
  '@native/image-gallery': 'image-gallery',
  '@native/video-gallery': 'video-gallery',
  '@native/files-previewer': 'files-previewer',
}

/**
 * How one `@native/files-previewer` entry renders. The name-derived kinds mirror
 * `FilePreviewKind`; the last two are host verdicts the renderer cannot reach on
 * its own — a NUL in the first bytes, a file past the read cap, a path outside
 * every root the media server serves, or nothing at the path at all.
 */
export type PreviewerFileKind =
  | 'image' | 'pdf' | 'video' | 'audio' | 'model' | 'office' | 'markdown' | 'notebook' | 'text'
  | 'unpreviewable'
  | 'missing'

export type PreviewerUnpreviewableReason = 'binary' | 'too_large' | 'outside_readable_roots'

export interface PreviewerFile {
  /** As the agent wrote it — what the header shows. */
  path: string
  /** Host-resolved; what every read and open uses. */
  absolutePath: string
  name: string
  kind: PreviewerFileKind
  /** Bytes; absent when missing. */
  size?: number
  /** Present only when `kind` is `unpreviewable`. */
  reason?: PreviewerUnpreviewableReason
  note?: string
}

/** Host-enforced input limits; the result must survive every harness's tool-result cap. */
export const FILES_PREVIEWER_MAX_FILES = 50
export const FILES_PREVIEWER_MAX_NOTE_CHARS = 500
export const BEFORE_AFTER_MAX_LABEL_CHARS = 80

export interface BeforeAfterImage {
  savedPath: string
  previewPath?: string
  label?: string
}

export interface BeforeAfterSpec {
  before: BeforeAfterImage
  after: BeforeAfterImage
  note?: string
  initialPosition?: number
}

export interface TaskSuggestionSpec {
  suggestionId: string
  taskId?: string
  botId?: string
  homeBound?: boolean
  title: string
  tldr: string
  prompt: string
  cwd?: string
  state?: 'pending' | 'launched' | 'dismissed'
  launchedRequestId?: string
  launchedEntryId?: string
}

export interface NativeWidgetPayload {
  kind: 'native'
  nativeType: NativeWidgetType
  title: string
  /** Present for `image-gallery` and `add-to-gallery`. */
  images?: ImageGenerationItem[]
  /** Present for `video-gallery` and `add-to-gallery`. */
  videos?: VideoGenerationItem[]
  /** Present for `files-previewer`: the root every `absolutePath` was resolved against. */
  root?: string
  /** Present for `files-previewer`. */
  files?: PreviewerFile[]
  media?: Array<ImageGenerationItem | VideoGenerationItem | AudioGenerationItem>
  beforeAfter?: BeforeAfterSpec
  view?: NativeViewSpec
  taskSuggestion?: TaskSuggestionSpec
}

/**
 * Saved template ids are validated against `/^[a-z0-9][a-z0-9_-]*$/`, so the `@native/` namespace
 * is unreachable by a user template and needs no collision handling.
 */
export function isNativeTemplateId(template: string): boolean {
  return template.startsWith(NATIVE_TEMPLATE_PREFIX)
}

export function nativeTypeFromTemplateId(template: string): NativeWidgetType | null {
  if (!isNativeTemplateId(template)) return null
  return Object.hasOwn(TEMPLATE_ID_TO_NATIVE_TYPE, template) ? TEMPLATE_ID_TO_NATIVE_TYPE[template]! : null
}

function renderableItems<T extends { savedPath?: string }>(value: unknown): T[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is T => {
    if (!item || typeof item !== 'object') return false
    const path = (item as { savedPath?: unknown }).savedPath
    return typeof path === 'string' && path.trim().length > 0
  })
}

const MEDIA_GALLERY_ITEM_TYPES: ReadonlySet<string> = new Set([
  'image_generation',
  'video_generation',
  'audio_generation',
])

function renderableMediaItems(
  value: unknown,
): Array<ImageGenerationItem | VideoGenerationItem | AudioGenerationItem> {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is ImageGenerationItem | VideoGenerationItem | AudioGenerationItem => {
    if (!item || typeof item !== 'object') return false
    const record = item as { savedPath?: unknown; type?: unknown }
    return (
      typeof record.type === 'string' &&
      MEDIA_GALLERY_ITEM_TYPES.has(record.type) &&
      typeof record.savedPath === 'string' &&
      record.savedPath.trim().length > 0
    )
  })
}

/**
 * Parse a `widget_show` result into a native payload, or null when the row should render normally.
 *
 * Total by construction: malformed JSON, a code widget, an unknown `nativeType` (a payload from a
 * newer build), and an empty item list all fall back to null — the caller then keeps the tool row,
 * which is the only outcome that cannot lose output.
 */
export function parseNativeWidgetResult(resultText: string | undefined): NativeWidgetPayload | null {
  if (!resultText) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(resultText)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null

  const record = parsed as Record<string, unknown>
  if (record.kind !== 'native') return null
  const nativeType = typeof record.nativeType === 'string' && (NATIVE_WIDGET_TYPES as readonly string[]).includes(record.nativeType)
    ? (record.nativeType as NativeWidgetType)
    : null
  if (!nativeType) return null

  const title = typeof record.title === 'string' ? record.title : ''

  if (nativeType === 'add-to-gallery') {
    const images = renderableItems<ImageGenerationItem>(record.images)
    const videos = renderableItems<VideoGenerationItem>(record.videos)
    if (images.length === 0 && videos.length === 0) return null
    return {
      kind: 'native',
      nativeType,
      title,
      ...(images.length > 0 ? { images } : {}),
      ...(videos.length > 0 ? { videos } : {}),
    }
  }
  if (nativeType === 'image-gallery') {
    const images = renderableItems<ImageGenerationItem>(record.images)
    return images.length > 0 ? { kind: 'native', nativeType, title, images } : null
  }
  if (nativeType === 'files-previewer') {
    // The previewer renders in place; it must never carry gallery items or the
    // turn-end collectors would show it twice.
    if (record.images !== undefined || record.videos !== undefined) return null
    const files = previewerFiles(record.files)
    const root = typeof record.root === 'string' ? record.root : ''
    return files.length > 0 && root ? { kind: 'native', nativeType, title, root, files } : null
  }
  if (nativeType === 'media-gallery') {
    if (record.images !== undefined || record.videos !== undefined) return null
    const media = renderableMediaItems(record.media)
    return media.length > 0 ? { kind: 'native', nativeType, title, media } : null
  }
  if (nativeType === 'before-after') {
    if (record.images !== undefined || record.videos !== undefined) return null
    const beforeAfter = parseBeforeAfterSpec(record.beforeAfter)
    return beforeAfter ? { kind: 'native', nativeType, title, beforeAfter } : null
  }
  if (nativeType === 'view') {
    if (record.images !== undefined || record.videos !== undefined) return null
    const view = parseNativeViewSpec(record.view)
    return view ? { kind: 'native', nativeType, title, view } : null
  }
  if (nativeType === 'task-suggestion') {
    if (record.images !== undefined || record.videos !== undefined) return null
    const taskSuggestion = parseTaskSuggestionSpec(record.taskSuggestion)
    return taskSuggestion ? { kind: 'native', nativeType, title: title || taskSuggestion.title, taskSuggestion } : null
  }
  const videos = renderableItems<VideoGenerationItem>(record.videos)
  return videos.length > 0 ? { kind: 'native', nativeType, title, videos } : null
}

function parseTaskSuggestionSpec(value: unknown): TaskSuggestionSpec | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const r = value as Record<string, unknown>
  const suggestionId = typeof r.suggestionId === 'string' ? r.suggestionId.trim() : ''
  const title = typeof r.title === 'string' ? r.title.trim() : ''
  const tldr = typeof r.tldr === 'string' ? r.tldr.trim() : ''
  const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : ''
  if (!suggestionId || !title || !tldr || !prompt) return null
  const state = r.state === 'pending' || r.state === 'launched' || r.state === 'dismissed'
    ? r.state
    : undefined
  return {
    suggestionId,
    ...(typeof r.taskId === 'string' && r.taskId.trim() ? { taskId: r.taskId.trim() } : {}),
    ...(typeof r.botId === 'string' && r.botId.trim() ? { botId: r.botId.trim() } : {}),
    ...(r.homeBound === true ? { homeBound: true } : {}),
    title,
    tldr,
    prompt,
    ...(typeof r.cwd === 'string' && r.cwd.trim() ? { cwd: r.cwd.trim() } : {}),
    ...(state ? { state } : {}),
    ...(typeof r.launchedRequestId === 'string' && r.launchedRequestId.trim() ? { launchedRequestId: r.launchedRequestId.trim() } : {}),
    ...(typeof r.launchedEntryId === 'string' && r.launchedEntryId.trim() ? { launchedEntryId: r.launchedEntryId.trim() } : {}),
  }
}

const PREVIEWER_KINDS: ReadonlySet<string> = new Set([
  'image', 'pdf', 'video', 'audio', 'model', 'office', 'markdown', 'notebook', 'text', 'unpreviewable', 'missing',
])

function previewerFiles(value: unknown): PreviewerFile[] {
  if (!Array.isArray(value)) return []
  const files: PreviewerFile[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    if (typeof r.path !== 'string' || typeof r.absolutePath !== 'string' || typeof r.name !== 'string') continue
    if (typeof r.kind !== 'string' || !PREVIEWER_KINDS.has(r.kind)) continue
    files.push({
      path: r.path,
      absolutePath: r.absolutePath,
      name: r.name,
      kind: r.kind as PreviewerFileKind,
      ...(typeof r.size === 'number' && Number.isFinite(r.size) ? { size: r.size } : {}),
      ...(typeof r.reason === 'string' ? { reason: r.reason as PreviewerUnpreviewableReason } : {}),
      ...(typeof r.note === 'string' && r.note ? { note: r.note } : {}),
    })
  }
  return files
}

function parseBeforeAfterImage(value: unknown): BeforeAfterImage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const r = value as Record<string, unknown>
  if (typeof r.savedPath !== 'string' || !r.savedPath.trim()) return null
  const savedPath = r.savedPath.trim()
  const previewPath = typeof r.previewPath === 'string' && r.previewPath.trim() ? r.previewPath.trim() : undefined
  const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, BEFORE_AFTER_MAX_LABEL_CHARS) : undefined
  return {
    savedPath,
    ...(previewPath && previewPath !== savedPath ? { previewPath } : {}),
    ...(label ? { label } : {}),
  }
}

function parseBeforeAfterSpec(value: unknown): BeforeAfterSpec | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const r = value as Record<string, unknown>
  const before = parseBeforeAfterImage(r.before)
  const after = parseBeforeAfterImage(r.after)
  if (!before || !after) return null
  const note = typeof r.note === 'string' && r.note.trim() ? r.note.trim().slice(0, FILES_PREVIEWER_MAX_NOTE_CHARS) : undefined
  const initialPosition = typeof r.initialPosition === 'number' && Number.isFinite(r.initialPosition)
    ? Math.min(100, Math.max(0, r.initialPosition))
    : undefined
  return {
    before,
    after,
    ...(note ? { note } : {}),
    ...(initialPosition !== undefined ? { initialPosition } : {}),
  }
}
