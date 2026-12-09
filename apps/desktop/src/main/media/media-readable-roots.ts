import { app } from 'electron'
import { existsSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import { CODEX_CLI_ACCOUNT_ID, codexAccountId, codexAccountProviderId } from '@superone/shared/codex-accounts'
import { BINARY_IMAGE_EXTENSIONS, fileKindFromName, type FilePreviewKind } from '@superone/shared/file-preview'
import { resolveAntigravityBrainRoots } from '@superone/acp/antigravity-profile'
import { codexAccountStore } from '../codex/codex-account-store'
import { builtInCaptureRoots, syncZoneRoot } from './media-output-paths'
import { mediaFileGrants } from './media-file-grants'
import { mediaGenOutputRoot } from '../media-gen/paths'
import { getReadableAssetRoots, isPathWithinAllowed, resolveRealPath } from '@superone/runtime/fs'
import { getRecentFolders } from '../recent-folders'
import { listWorktreePaths } from '../session/session-repo'

/**
 * Roots the chat gallery may stream: project folders, worktrees, Grok/Codex
 * asset dirs, the session sync zone, and the legacy generated-media and temp
 * capture roots that saved transcripts still link by absolute path.
 *
 * media-server and the local-file protocol must share this list — generated
 * media, screenshots and action recordings live outside any project, and a
 * fallback to local-file:// 403s if any root is missing.
 */
export function getMediaReadableRoots(): string[] {
  return getReadableAssetRoots([
    // Workspace folders too: a generated image living under one is otherwise
    // 403'd by both the media server and the local-file protocol.
    ...getRecentFolders().flatMap((f) => [f.path, ...(f.extraDirs ?? [])]),
    ...listWorktreePaths(),
    // Where every session artifact lives now (session-sync-zone.md §7).
    syncZoneRoot(),
    // Read-only: generations and captures written before the zone existed.
    mediaGenOutputRoot(),
    ...builtInCaptureRoots(),
    ...resolveAntigravityBrainRoots(),
    // Read-only: recordings were written here before they moved to the temp
    // root, and saved transcripts still link them by absolute path.
    legacyActionRecordingRoot(),
  ])
}

export function isMediaPathReadable(path: string): boolean {
  return isPathWithinAllowed(path, getMediaReadableRoots()) || isCodexAccountGeneratedImage(path) || mediaFileGrants().has(path)
}

function isCodexAccountGeneratedImage(path: string): boolean {
  const realPath = resolveRealPath(path)
  if (!BINARY_IMAGE_EXTENSIONS.has(extname(realPath).toLowerCase())) return false
  const accountsRoot = resolveRealPath(codexAccountStore().root)
  const [account, directory, entry] = relative(accountsRoot, realPath).split(sep)
  if (!account || account === CODEX_CLI_ACCOUNT_ID || directory !== 'generated_images' || !entry) return false
  // Check the canonical path under the managed account root so links to other
  // files stay blocked and images in preserved, removed profiles still render.
  try {
    return codexAccountId(codexAccountProviderId(account)) !== null
  } catch {
    return false
  }
}

/** Kinds a preview loads through local-file / the media server rather than IPC. */
const STREAMED_PREVIEW_KINDS: ReadonlySet<FilePreviewKind> = new Set(['image', 'pdf', 'video', 'audio', 'model', 'office'])

/**
 * Let a media file opened for preview stream wherever it lives (an agent's own
 * worktree, any absolute path). Grants that exact file, never its directory:
 * both servers also answer built-in browser pages. True when this call made it
 * streamable, so a view that already got a 403 knows to reload.
 */
export function grantPreviewMedia(path: string): boolean {
  if (!STREAMED_PREVIEW_KINDS.has(fileKindFromName(path))) return false
  const real = resolveRealPath(path)
  if (!existsSync(real) || isMediaPathReadable(real)) return false
  mediaFileGrants().add(real)
  return true
}

/** Where `adoptActionRecording` wrote until 2026-09; nothing writes here any more. */
export function legacyActionRecordingRoot(): string {
  return join(app.getPath('userData'), 'recordings')
}
