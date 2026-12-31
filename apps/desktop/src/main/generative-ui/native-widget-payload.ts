/**
 * Host side of `widget_show({ template: '@native/…' })`.
 *
 * A code widget is handed straight to the frame, but a native one has to be *prepared*: the agent
 * holds bytes (it just called some provider's HTTP API), while the galleries render files from disk
 * so the viewer, download, and drag-to-Finder affordances work. Turning those bytes into the same
 * on-disk shape a built-in generation produces is what makes an agent-authored adapter
 * indistinguishable from `media_generate_image` downstream.
 *
 * Errors here are deliberate and loud. An empty or unresolvable gallery must never reach the
 * renderer: the tool row hides itself whenever a native payload parses, so a payload with nothing
 * renderable in it would erase the call from the transcript entirely.
 */
import { existsSync } from 'fs'
import { isAbsolute, resolve } from 'node:path'
import type { AudioGenerationItem, ImageGenerationItem, VideoGenerationItem } from '@superone/shared/agent-types'
import { fileKindFromName } from '@superone/shared/file-preview'
import { BEFORE_AFTER_MAX_LABEL_CHARS, FILES_PREVIEWER_MAX_NOTE_CHARS, type NativeWidgetPayload, type NativeWidgetType } from '@superone/shared/generative-ui/native-widgets'
import { attachImagePreviews, type ImagePreviewDeps } from '../media-gen/image-preview'
import { persistAudios, persistImages, persistVideos, type PersistableFile } from '../media-gen/storage'
import type { SavedImage } from '../media-gen/types'

/**
 * Agent-facing catalog. `widget_list_templates` prints this next to the saved templates so the
 * native surfaces are discovered the same way a saved one is — the tool description only has to
 * say the namespace exists.
 */
export interface NativeTemplateCatalogEntry {
  id: string
  category: 'action' | 'ui'
  type: NativeWidgetType
  description: string
}

export const NATIVE_TEMPLATE_CATALOG: NativeTemplateCatalogEntry[] = [
  {
    id: '@native/action/add-to-gallery',
    category: 'action',
    type: 'add-to-gallery',
    description:
      'Appends images and/or videos you produced (from a custom provider, script, or adapter) to an ordinary (non-bot) session\'s turn-end media gallery (viewer, download, drag to Finder). '
      + 'Not an inline UI card, and not shown automatically in Bot chats (in Bot chats, embed media directly in your reply or use @native/ui/media-gallery). '
      + 'data: { images?: [{ path } | { base64, mediaType }], videos?: [{ path } | { base64, mediaType }], prompt?, params?: { [label]: string | number }, warnings?: string[] }.',
  },
  {
    id: '@native/ui/media-gallery',
    category: 'ui',
    type: 'media-gallery',
    description:
      'Prefer for images, videos, and audio — renders an inline media showcase / carousel at the call site with lightbox/players and an optional per-item `note` caption. '
      + 'data: { items: [{ path, note? } | { base64, mediaType, note? }], prompt?, params?: { [label]: string | number }, warnings?: string[] }.',
  },
  {
    id: '@native/ui/before-after',
    category: 'ui',
    type: 'before-after',
    description:
      'Interactive before/after image comparison slider — drag the divider handle to compare an older image against a newer one (ideal for UI diffs, image generation iterations, and visual edits). '
      + 'data: { before: { path, label? } | { base64, mediaType, label? }, after: { path, label? } | { base64, mediaType, label? }, note?, initialPosition? } — paths may be absolute or relative to your working directory; initialPosition is 0–100 (default 50).',
  },
  {
    id: '@native/ui/files-previewer',
    category: 'ui',
    type: 'files-previewer',
    description:
      'General file previewer for code, PDFs, Markdown, notebooks, Office files, 3D models, or mixed code+docs+screenshots — renders a fixed-height inline carousel with a note under each file. '
      + 'data: { files: [{ path, note? }] } — path relative to your working directory or absolute, note is plain text.',
  },
  {
    id: '@native/ui/view',
    category: 'ui',
    type: 'view',
    description:
      'Declarative native UI component tree rendered natively on desktop and mobile without an iframe — ideal for KPI dashboards, option comparisons, interactive sliders/toggles/selects/tabs with live {{ expr }} formulas, sortable/searchable tables, and lightweight bar/line/pie charts. '
      + 'data: { state?: Record<string, string | number | boolean>, children: NativeViewNode[] }.',
  },
  {
    id: '@native/ui/task-suggestion',
    category: 'ui',
    type: 'task-suggestion',
    description:
      'Interactive task suggestion card the user may click to launch as a new session (or Bot Home request inside Bot Home). '
      + 'data: { title: string, tldr: string, prompt: string, cwd?: string }.',
  },
]

export function formatNativeTemplateList(): string {
  const formatSection = (category: NativeTemplateCatalogEntry['category']) =>
    NATIVE_TEMPLATE_CATALOG
      .filter((entry) => entry.category === category)
      .map(({ id, description }) => `- \`${id}\` — ${description}`)
      .join('\n')

  return [
    '# Built-in native templates',
    '',
    'Pass one as `widget_show({ template })`.',
    '',
    '## Native Actions',
    '',
    'Actions feed SuperOne\'s turn-end media gallery in ordinary sessions rather than rendering an inline card.',
    '',
    formatSection('action'),
    '',
    '## Native UI',
    '',
    'UI templates render an inline SuperOne surface directly at the call site.',
    '',
    formatSection('ui'),
  ].join('\n')
}

export interface NativeWidgetBuildDeps {
  /** Where agent-supplied bytes land — normally `mediaGenOutputDir(sessionId)`. */
  outputDir: string
  generationId: string
  resolveRoot?: string
  previewDeps?: ImagePreviewDeps
  fileExists?: (path: string) => boolean
  grantFile?: (path: string) => void
}

export interface BuiltNativeWidgetPayload {
  payload?: NativeWidgetPayload
  error?: string
}

/** One entry as the agent writes it: either a file it already has, or bytes it just fetched. */
interface MediaEntryInput {
  path?: unknown
  base64?: unknown
  mediaType?: unknown
  note?: unknown
  label?: unknown
}

interface ResolvedBeforeAfterEntry {
  entry: ResolvedEntry
  label?: string
}

type MediaKind = 'image' | 'video' | 'audio'

interface ResolvedMediaGalleryEntry {
  kind: MediaKind
  entry: ResolvedEntry
  note?: string
}

type ResolvedEntry = { kind: 'path'; path: string } | { kind: 'bytes'; file: PersistableFile }

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function toParams(value: unknown): { key: string; value: string }[] {
  const record = asRecord(value)
  if (!record) return []
  const params: { key: string; value: string }[] = []
  for (const [key, raw] of Object.entries(record)) {
    if (typeof raw === 'string' && raw.trim()) params.push({ key, value: raw.trim() })
    else if (typeof raw === 'number' && Number.isFinite(raw)) params.push({ key, value: String(raw) })
  }
  return params
}

function toWarnings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const warnings = value.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
  return warnings.length > 0 ? warnings : undefined
}

/**
 * Resolve every entry before writing anything, so a bad entry halfway through the list does not
 * leave orphaned files behind from the ones that came first.
 */
function resolveEntries(
  entries: unknown,
  field: string,
  fileExists: (path: string) => boolean,
): { resolved?: ResolvedEntry[]; error?: string } {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { error: `[Error] widget_show with this native template requires a non-empty \`data.${field}\` array, where each entry is { path } for a file already on disk or { base64, mediaType } for bytes you just fetched.` }
  }

  const resolved: ResolvedEntry[] = []
  for (const [index, raw] of entries.entries()) {
    const entry = (asRecord(raw) ?? {}) as MediaEntryInput
    const at = `${field}[${index}]`

    if (typeof entry.path === 'string' && entry.path.trim()) {
      const path = entry.path.trim()
      if (!fileExists(path)) return { error: `[Error] ${at} points at a file that does not exist: ${path}` }
      resolved.push({ kind: 'path', path })
      continue
    }

    if (typeof entry.base64 === 'string' && entry.base64.trim()) {
      const bytes = Buffer.from(entry.base64, 'base64')
      if (bytes.length === 0) return { error: `[Error] ${at}.base64 did not decode to any bytes.` }
      resolved.push({
        kind: 'bytes',
        file: {
          uint8Array: new Uint8Array(bytes),
          ...(typeof entry.mediaType === 'string' && entry.mediaType ? { mediaType: entry.mediaType } : {}),
        },
      })
      continue
    }

    return { error: `[Error] ${at} needs either \`path\` (a file on disk) or \`base64\` (raw bytes); neither was set.` }
  }
  return { resolved }
}

/**
 * Write the byte entries in one batch and splice them back into their original positions, so the
 * gallery order matches the order the agent asked for.
 */
function materialize(
  resolved: ResolvedEntry[],
  persist: (files: PersistableFile[], outputDir: string, generationId: string) => SavedImage[],
  deps: NativeWidgetBuildDeps,
): string[] {
  const byteFiles = resolved.flatMap((entry) => entry.kind === 'bytes' ? [entry.file] : [])
  const written = byteFiles.length > 0 ? persist(byteFiles, deps.outputDir, deps.generationId) : []
  let cursor = 0
  return resolved.map((entry) => entry.kind === 'path' ? entry.path : written[cursor++].path)
}

interface SharedMediaMeta {
  status: 'completed'
  params?: { key: string; value: string }[]
  warnings?: string[]
}

function buildImageItems(
  resolved: ResolvedEntry[],
  deps: NativeWidgetBuildDeps,
  shared: SharedMediaMeta,
  prompt: string | undefined,
): ImageGenerationItem[] {
  const paths = materialize(resolved, persistImages, deps)
  let previews: SavedImage[] = []
  try {
    previews = attachImagePreviews(paths.map((path) => ({ path, mediaType: 'image/png' })), deps.previewDeps)
  } catch { /* fall back to the originals */ }
  return paths.map((savedPath, index) => {
    const previewPath = previews[index]?.previewPath
    deps.grantFile?.(savedPath)
    if (previewPath && previewPath !== savedPath) deps.grantFile?.(previewPath)
    return {
      id: `${deps.generationId}-${index}`,
      type: 'image_generation',
      ...shared,
      savedPath,
      ...(previewPath && previewPath !== savedPath ? { previewPath } : {}),
      ...(prompt ? { revisedPrompt: prompt } : {}),
    }
  })
}

function buildVideoItems(
  resolved: ResolvedEntry[],
  deps: NativeWidgetBuildDeps,
  shared: SharedMediaMeta,
  prompt: string | undefined,
): VideoGenerationItem[] {
  return materialize(resolved, persistVideos, deps).map((savedPath, index) => {
    deps.grantFile?.(savedPath)
    return {
      id: `${deps.generationId}-${index}`,
      type: 'video_generation',
      ...shared,
      savedPath,
      ...(prompt ? { prompt } : {}),
    }
  })
}

function buildAudioItems(
  resolved: ResolvedEntry[],
  deps: NativeWidgetBuildDeps,
  shared: SharedMediaMeta,
  prompt: string | undefined,
): AudioGenerationItem[] {
  return materialize(resolved, persistAudios, deps).map((savedPath, index) => {
    deps.grantFile?.(savedPath)
    return {
      id: `${deps.generationId}-${index}`,
      type: 'audio_generation',
      ...shared,
      savedPath,
      ...(prompt ? { prompt } : {}),
    }
  })
}

function classifyMediaType(mediaType: unknown): MediaKind | null {
  if (typeof mediaType !== 'string') return null
  const normalized = mediaType.trim().toLowerCase()
  if (normalized.startsWith('image/')) return 'image'
  if (normalized.startsWith('video/')) return 'video'
  if (normalized.startsWith('audio/')) return 'audio'
  return null
}

function resolveMediaGalleryEntries(
  entries: unknown,
  fileExists: (path: string) => boolean,
): { resolved?: ResolvedMediaGalleryEntry[]; error?: string } {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { error: '[Error] widget_show with @native/ui/media-gallery requires a non-empty `data.items` array, where each entry is { path, note? } or { base64, mediaType, note? }.' }
  }

  const resolved: ResolvedMediaGalleryEntry[] = []
  for (const [index, raw] of entries.entries()) {
    const entry = (asRecord(raw) ?? {}) as MediaEntryInput
    const at = `items[${index}]`

    const note = typeof entry.note === 'string' ? entry.note.trim() : ''
    if (note.length > FILES_PREVIEWER_MAX_NOTE_CHARS) {
      return { error: `[Error] ${at}.note is ${note.length} characters; keep notes under ${FILES_PREVIEWER_MAX_NOTE_CHARS}.` }
    }

    if (typeof entry.path === 'string' && entry.path.trim()) {
      const path = entry.path.trim()
      if (!fileExists(path)) return { error: `[Error] ${at} points at a file that does not exist: ${path}` }
      const byName = fileKindFromName(path)
      const kind: MediaKind | null =
        byName === 'image' || byName === 'video' || byName === 'audio'
          ? byName
          : classifyMediaType(entry.mediaType)
      if (!kind) {
        return { error: `[Error] ${at} is not a supported image, video, or audio file: ${path}` }
      }
      resolved.push({ kind, entry: { kind: 'path', path }, ...(note ? { note } : {}) })
      continue
    }

    if (typeof entry.base64 === 'string' && entry.base64.trim()) {
      const kind = classifyMediaType(entry.mediaType)
      if (!kind) {
        return { error: `[Error] ${at}.mediaType must be an image/*, video/*, or audio/* MIME type.` }
      }
      const bytes = Buffer.from(entry.base64, 'base64')
      if (bytes.length === 0) return { error: `[Error] ${at}.base64 did not decode to any bytes.` }
      resolved.push({
        kind,
        entry: {
          kind: 'bytes',
          file: {
            uint8Array: new Uint8Array(bytes),
            mediaType: (entry.mediaType as string).trim(),
          },
        },
        ...(note ? { note } : {}),
      })
      continue
    }

    return { error: `[Error] ${at} needs either \`path\` (a file on disk) or \`base64\` (raw bytes); neither was set.` }
  }
  return { resolved }
}

function buildMediaGalleryItems(
  resolved: ResolvedMediaGalleryEntry[],
  deps: NativeWidgetBuildDeps,
  shared: SharedMediaMeta,
  prompt: string | undefined,
): Array<ImageGenerationItem | VideoGenerationItem | AudioGenerationItem> {
  const imageEntries = resolved.filter((r) => r.kind === 'image').map((r) => r.entry)
  const videoEntries = resolved.filter((r) => r.kind === 'video').map((r) => r.entry)
  const audioEntries = resolved.filter((r) => r.kind === 'audio').map((r) => r.entry)

  const images = imageEntries.length > 0 ? buildImageItems(imageEntries, deps, shared, prompt) : []
  const videos = videoEntries.length > 0 ? buildVideoItems(videoEntries, deps, shared, prompt) : []
  const audios = audioEntries.length > 0 ? buildAudioItems(audioEntries, deps, shared, prompt) : []

  let imgIdx = 0
  let vidIdx = 0
  let audIdx = 0

  return resolved.map((item, index) => {
    const built =
      item.kind === 'image'
        ? images[imgIdx++]
        : item.kind === 'video'
          ? videos[vidIdx++]
          : audios[audIdx++]
    return {
      ...built,
      id: `${deps.generationId}-${index}`,
      ...(item.note ? { note: item.note } : {}),
    }
  })
}

function resolveBeforeAfterEntry(
  raw: unknown,
  field: 'before' | 'after',
  fileExists: (path: string) => boolean,
  resolveRoot?: string,
): { resolved?: ResolvedBeforeAfterEntry; error?: string } {
  const entry = asRecord(raw) as MediaEntryInput | undefined
  if (!entry) {
    return {
      error: `[Error] widget_show with @native/ui/before-after requires \`data.${field}\` to be { path, label? } or { base64, mediaType, label? }.`,
    }
  }

  const label = typeof entry.label === 'string' ? entry.label.trim() : ''
  if (label.length > BEFORE_AFTER_MAX_LABEL_CHARS) {
    return { error: `[Error] ${field}.label is ${label.length} characters; keep labels under ${BEFORE_AFTER_MAX_LABEL_CHARS}.` }
  }

  if (typeof entry.path === 'string' && entry.path.trim()) {
    const rawPath = entry.path.trim()
    const resolvedPath = !isAbsolute(rawPath) && resolveRoot ? resolve(resolveRoot, rawPath) : rawPath
    if (!fileExists(resolvedPath)) {
      return { error: `[Error] ${field} points at a file that does not exist: ${rawPath}` }
    }
    const isImage = fileKindFromName(resolvedPath) === 'image' || classifyMediaType(entry.mediaType) === 'image'
    if (!isImage) {
      return { error: `[Error] ${field} is not a supported image file: ${rawPath}` }
    }
    return { resolved: { entry: { kind: 'path', path: resolvedPath }, ...(label ? { label } : {}) } }
  }

  if (typeof entry.base64 === 'string' && entry.base64.trim()) {
    if (classifyMediaType(entry.mediaType) !== 'image') {
      return { error: `[Error] ${field}.mediaType must be an image/* MIME type.` }
    }
    const bytes = Buffer.from(entry.base64, 'base64')
    if (bytes.length === 0) return { error: `[Error] ${field}.base64 did not decode to any bytes.` }
    return {
      resolved: {
        entry: {
          kind: 'bytes',
          file: {
            uint8Array: new Uint8Array(bytes),
            mediaType: (entry.mediaType as string).trim(),
          },
        },
        ...(label ? { label } : {}),
      },
    }
  }

  return { error: `[Error] ${field} needs either \`path\` (an image file on disk) or \`base64\` (raw image bytes); neither was set.` }
}

export function buildNativeWidgetPayload(
  nativeType: Exclude<NativeWidgetType, 'files-previewer' | 'view' | 'task-suggestion'>,
  title: string,
  data: Record<string, unknown> | undefined,
  deps: NativeWidgetBuildDeps,
): BuiltNativeWidgetPayload {
  const fileExists = deps.fileExists ?? existsSync
  const prompt = typeof data?.prompt === 'string' && data.prompt.trim() ? data.prompt.trim() : undefined
  const params = toParams(data?.params)
  const warnings = toWarnings(data?.warnings)
  const shared: SharedMediaMeta = {
    status: 'completed',
    ...(params.length > 0 ? { params } : {}),
    ...(warnings ? { warnings } : {}),
  }

  if (nativeType === 'add-to-gallery') {
    const hasImages = data?.images !== undefined
    const hasVideos = data?.videos !== undefined
    if (!hasImages && !hasVideos) {
      return {
        error: '[Error] widget_show with @native/action/add-to-gallery requires a non-empty `data.images` and/or `data.videos` array, where each entry is { path } for a file already on disk or { base64, mediaType } for bytes you just fetched.',
      }
    }

    let resolvedImages: ResolvedEntry[] | undefined
    if (hasImages) {
      const result = resolveEntries(data.images, 'images', fileExists)
      if (!result.resolved) return { error: result.error }
      resolvedImages = result.resolved
    }

    let resolvedVideos: ResolvedEntry[] | undefined
    if (hasVideos) {
      const result = resolveEntries(data.videos, 'videos', fileExists)
      if (!result.resolved) return { error: result.error }
      resolvedVideos = result.resolved
    }

    const images = resolvedImages ? buildImageItems(resolvedImages, deps, shared, prompt) : undefined
    const videos = resolvedVideos ? buildVideoItems(resolvedVideos, deps, shared, prompt) : undefined
    return {
      payload: {
        kind: 'native',
        nativeType,
        title,
        ...(images ? { images } : {}),
        ...(videos ? { videos } : {}),
      },
    }
  }

  if (nativeType === 'media-gallery') {
    const { resolved, error } = resolveMediaGalleryEntries(data?.items, fileExists)
    if (!resolved) return { error }
    return {
      payload: {
        kind: 'native',
        nativeType,
        title,
        media: buildMediaGalleryItems(resolved, deps, shared, prompt),
      },
    }
  }

  if (nativeType === 'before-after') {
    const note = typeof data?.note === 'string' ? data.note.trim() : ''
    if (note.length > FILES_PREVIEWER_MAX_NOTE_CHARS) {
      return { error: `[Error] data.note is ${note.length} characters; keep notes under ${FILES_PREVIEWER_MAX_NOTE_CHARS}.` }
    }
    let initialPosition: number | undefined
    if (data?.initialPosition !== undefined) {
      if (typeof data.initialPosition !== 'number' || !Number.isFinite(data.initialPosition) || data.initialPosition < 0 || data.initialPosition > 100) {
        return { error: '[Error] data.initialPosition must be a number between 0 and 100.' }
      }
      initialPosition = data.initialPosition
    }
    const before = resolveBeforeAfterEntry(data?.before, 'before', fileExists, deps.resolveRoot)
    if (!before.resolved) return { error: before.error }
    const after = resolveBeforeAfterEntry(data?.after, 'after', fileExists, deps.resolveRoot)
    if (!after.resolved) return { error: after.error }

    const [beforeItem, afterItem] = buildImageItems(
      [before.resolved.entry, after.resolved.entry],
      deps,
      { status: 'completed' },
      undefined,
    )
    return {
      payload: {
        kind: 'native',
        nativeType,
        title,
        beforeAfter: {
          before: {
            savedPath: beforeItem.savedPath!,
            ...(beforeItem.previewPath ? { previewPath: beforeItem.previewPath } : {}),
            ...(before.resolved.label ? { label: before.resolved.label } : {}),
          },
          after: {
            savedPath: afterItem.savedPath!,
            ...(afterItem.previewPath ? { previewPath: afterItem.previewPath } : {}),
            ...(after.resolved.label ? { label: after.resolved.label } : {}),
          },
          ...(note ? { note } : {}),
          ...(initialPosition !== undefined ? { initialPosition } : {}),
        },
      },
    }
  }

  const field = nativeType === 'image-gallery' ? 'images' : 'videos'
  const { resolved, error } = resolveEntries(data?.[field], field, fileExists)
  if (!resolved) return { error }

  if (nativeType === 'image-gallery') {
    return { payload: { kind: 'native', nativeType, title, images: buildImageItems(resolved, deps, shared, prompt) } }
  }

  return { payload: { kind: 'native', nativeType, title, videos: buildVideoItems(resolved, deps, shared, prompt) } }
}
