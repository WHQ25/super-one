import { useCallback, useEffect, useState } from 'react'
import type { PreviewerFile, PreviewerFileKind } from '@superone/shared/generative-ui/native-widgets'
import { localFileUrlToPath, toLocalFileUrl, toMediaUrl } from '@/lib/path-utils'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { resolveDisplayMedia, resolveMediaSrcForProject } from '@/lib/remote-media-url'

/**
 * What the stage needs for one slide. The host already decided `kind`, so the
 * loader only has to fetch what that kind consumes: text-class kinds read their
 * bytes over IPC, media kinds get a URL and load when the element mounts, and
 * verdict kinds (`missing`, `unpreviewable`) have nothing to load at all.
 */
export type PreviewerLoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; content?: string; url?: string }
  | { status: 'error'; error: PreviewerLoadError }

export type PreviewerLoadError = 'missing' | 'binary' | 'too_large' | 'outside' | 'undecodable' | 'io'

const TEXT_KINDS: ReadonlySet<PreviewerFileKind> = new Set(['text', 'markdown', 'notebook'])

function mediaUrl(file: PreviewerFile): string {
  // A `data:` "path" never comes from the host; it is how stories and fixtures
  // feed the stage without a media server.
  if (file.absolutePath.startsWith('data:')) return file.absolutePath
  // Video, audio and models stream from the media server (range requests).
  // Office documents are a whole-file fetch: the viewer caps that body itself.
  return file.kind === 'video' || file.kind === 'audio' || file.kind === 'model' ? toMediaUrl(file.absolutePath) : toLocalFileUrl(file.absolutePath)
}

/**
 * A node-session media file has no desktop file:// path; resolve it through
 * the same remote-media path the markdown images use — readProjectFile ->
 * resolveSessionFile -> the local-file URL of its desktop copy
 * (inline-files-previewer.md §4.3).
 */
function isRemoteMedia(root: string, file: PreviewerFile): boolean {
  return !!parseRemoteProjectKey(root) && !file.absolutePath.startsWith('data:')
}

async function resolveRemoteMediaUrl(root: string, file: PreviewerFile): Promise<{ url: string } | { failure: 'too-large' | 'unavailable' }> {
  const resolved = await resolveDisplayMedia(resolveMediaSrcForProject(file.absolutePath, root))
  if (!('url' in resolved)) return resolved
  // Zone media comes back as its mirror's local-file URL: from here on
  // it is a local file, and streams the way one does.
  const mirror = localFileUrlToPath(resolved.url)
  return { url: mirror ? mediaUrl({ ...file, absolutePath: mirror }) : resolved.url }
}

/** The URL a media-class slide loads from; `null` when a remote file cannot be resolved. */
export function resolvePreviewerMediaUrl(root: string, file: PreviewerFile): Promise<string | null> {
  if (!isRemoteMedia(root, file)) return Promise.resolve(mediaUrl(file))
  return resolveRemoteMediaUrl(root, file).then((result) => ('url' in result ? result.url : null))
}

/** The slide's state as soon as its request starts; only text and remote media go on to load. */
function startState(root: string, file: PreviewerFile, active: boolean): PreviewerLoadState {
  if (!active) return { status: 'idle' }
  if (file.kind === 'missing') return { status: 'error', error: 'missing' }
  if (file.kind === 'unpreviewable') {
    return { status: 'error', error: file.reason === 'binary' ? 'binary' : file.reason === 'too_large' ? 'too_large' : 'outside' }
  }
  if (!TEXT_KINDS.has(file.kind) && !isRemoteMedia(root, file)) return { status: 'ready', url: mediaUrl(file) }
  return { status: 'loading' }
}

function languageToError(language: string): PreviewerLoadError | null {
  if (language === 'binary') return 'binary'
  if (language === 'too-large') return 'too_large'
  return null
}

export function usePreviewerFile(root: string, file: PreviewerFile, active: boolean): {
  state: PreviewerLoadState
  /** Flip a media slide into the error state when its element cannot decode the bytes. */
  markUndecodable: () => void
  /** Re-run the host's verdict; the answer replaces `file` upstream when it changed. */
  restat: () => Promise<PreviewerFile>
} {
  const [state, setState] = useState<PreviewerLoadState>({ status: 'idle' })
  const key = `${root}\0${file.absolutePath}\0${file.kind}`

  // A new request (or (de)activation) starts its state during render; the effect only loads.
  const request = `${active}\0${key}`
  const [stateFor, setStateFor] = useState<string | null>(null)
  if (stateFor !== request) {
    setStateFor(request)
    setState(startState(root, file, active))
  }

  useEffect(() => {
    if (!active || file.kind === 'missing' || file.kind === 'unpreviewable') return
    if (!TEXT_KINDS.has(file.kind)) {
      if (isRemoteMedia(root, file)) {
        let cancelled = false
        void resolveRemoteMediaUrl(root, file).then((result) => {
          if (cancelled) return
          if (!('url' in result)) {
            setState({ status: 'error', error: result.failure === 'too-large' ? 'too_large' : 'io' })
            return
          }
          setState({ status: 'ready', url: result.url })
        }).catch(() => { if (!cancelled) setState({ status: 'error', error: 'io' }) })
        return () => { cancelled = true }
      }
      return
    }

    let cancelled = false
    window.app.readProjectFile(root, file.absolutePath).then((result) => {
      if (cancelled) return
      if (result.error) { setState({ status: 'error', error: 'io' }); return }
      const verdict = languageToError(result.language)
      if (verdict) { setState({ status: 'error', error: verdict }); return }
      setState({ status: 'ready', content: result.content })
    }).catch(() => {
      if (!cancelled) setState({ status: 'error', error: 'io' })
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` folds root, path and kind; a retry that changes the kind re-runs this
  }, [key, active])

  const markUndecodable = useCallback(() => setState({ status: 'error', error: 'undecodable' }), [])
  // Re-stat by absolute path: a remote root has no live cwd to resolve a
  // relative `path` against, and the absolute one is what the builder decided.
  // The label and note are the agent's and survive the answer.
  const restat = useCallback(async () => {
    const next = await window.app.statPreviewFile(root, file.absolutePath)
    return { ...next, path: file.path, ...(file.note ? { note: file.note } : {}) }
  }, [root, file.absolutePath, file.path, file.note])

  return { state, markUndecodable, restat }
}
