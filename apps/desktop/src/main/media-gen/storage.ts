import { ensureArtifactDir } from '../environment/zone-owner'
import { renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { SavedImage } from './types'
import { registerZoneArtifact } from './zone-artifact'

const IMAGE_EXT_BY_MEDIA_TYPE: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
}

const VIDEO_EXT_BY_MEDIA_TYPE: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
}

const AUDIO_EXT_BY_MEDIA_TYPE: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/flac': 'flac',
  'audio/aac': 'aac',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/ogg': 'ogg',
}

/**
 * What persisting actually reads. Narrower than `GeneratedFile` so a caller that produced bytes
 * itself — the video drivers, which no longer go through the SDK — can persist them without having
 * to fabricate an SDK object around them.
 */
export interface PersistableFile {
  mediaType?: string
  uint8Array: Uint8Array
  base64?: string
}

/**
 * Write generated files to disk atomically (tmp + rename), so a crashed or concurrent run can never
 * leave a half-written file behind that a later read would treat as complete.
 */
function persistFiles(
  files: readonly PersistableFile[],
  outputDir: string,
  generationId: string,
  extByMediaType: Record<string, string>,
  fallbackMediaType: string,
  withBase64: boolean,
): SavedImage[] {
  ensureArtifactDir(outputDir)
  return files.map((file, index) => {
    const mediaType = file.mediaType || fallbackMediaType
    const extension = extByMediaType[mediaType] ?? 'bin'
    const filePath = join(outputDir, `${generationId}-${index}.${extension}`)
    const tmpPath = `${filePath}.${process.pid}.tmp`
    writeFileSync(tmpPath, file.uint8Array)
    renameSync(tmpPath, filePath)
    registerZoneArtifact(filePath, file.uint8Array)
    return { path: filePath, mediaType, ...(withBase64 ? { base64: file.base64 } : {}) }
  })
}

export function persistImages(
  images: readonly PersistableFile[],
  outputDir: string,
  generationId: string,
): SavedImage[] {
  return persistFiles(images, outputDir, generationId, IMAGE_EXT_BY_MEDIA_TYPE, 'image/png', true)
}

/**
 * Videos deliberately skip the base64 copy an image keeps: a single clip runs to tens of megabytes
 * and nothing downstream reads it — the renderer plays the file from disk.
 */
export function persistVideos(
  videos: readonly PersistableFile[],
  outputDir: string,
  generationId: string,
): SavedImage[] {
  return persistFiles(videos, outputDir, generationId, VIDEO_EXT_BY_MEDIA_TYPE, 'video/mp4', false)
}

export function persistAudios(
  audios: readonly PersistableFile[],
  outputDir: string,
  generationId: string,
): SavedImage[] {
  return persistFiles(audios, outputDir, generationId, AUDIO_EXT_BY_MEDIA_TYPE, 'audio/mpeg', false)
}
