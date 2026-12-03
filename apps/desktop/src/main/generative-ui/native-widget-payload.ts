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
import type { ImageGenerationItem, VideoGenerationItem } from '@superone/shared/agent-types'
import type { NativeWidgetPayload, NativeWidgetType } from '@superone/shared/generative-ui/native-widgets'
import { attachImagePreviews, type ImagePreviewDeps } from '../media-gen/image-preview'
import { persistImages, persistVideos, type PersistableFile } from '../media-gen/storage'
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
      'Appends images and/or videos you produced (from a custom provider, script, or adapter) to an ordinary session\'s turn-end media gallery (viewer, download, drag to Finder). '
      + 'Not an inline UI card, and not shown automatically in Bot chats (in Bot chats, embed media directly in your reply or use @native/ui/files-previewer). '
      + 'data: { images?: [{ path } | { base64, mediaType }], videos?: [{ path } | { base64, mediaType }], prompt?, params?: { [label]: string | number }, warnings?: string[] }.',
  },
  {
    id: '@native/ui/files-previewer',
    category: 'ui',
    type: 'files-previewer',
    description:
      'Renders an inline multi-file / mixed-media previewer card at the call site — a fixed-height carousel of files with a note under each (arrows on desktop, swipe on the phone, tap to open the real viewer). '
      + 'Anything the activity panel can preview: images, PDF, video, audio, Markdown, notebooks, source and text. '
      + 'data: { files: [{ path, note? }] } — path relative to your working directory or absolute, note is plain text.',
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

export function buildNativeWidgetPayload(
  nativeType: Exclude<NativeWidgetType, 'files-previewer'>,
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

  const field = nativeType === 'image-gallery' ? 'images' : 'videos'
  const { resolved, error } = resolveEntries(data?.[field], field, fileExists)
  if (!resolved) return { error }

  if (nativeType === 'image-gallery') {
    return { payload: { kind: 'native', nativeType, title, images: buildImageItems(resolved, deps, shared, prompt) } }
  }

  return { payload: { kind: 'native', nativeType, title, videos: buildVideoItems(resolved, deps, shared, prompt) } }
}
