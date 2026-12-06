import { useEffect, useState } from 'react'
import { isRemoteMediaUrl, resolveDisplayMediaSrc } from '@/lib/remote-media-url'
import { localFileUrlToPath, mediaUrlFor } from '@/lib/path-utils'
import { useMediaServerPort } from './use-media-server-port'

/** One preview-grant request per local path this run; true when it made the file streamable. */
const grants = new Map<string, Promise<boolean>>()
/** Paths whose first load could have 403'd before their grant landed. */
const newlyGranted = new Set<string>()

function grantOnce(path: string): Promise<boolean> {
  let pending = grants.get(path)
  if (!pending) {
    pending = Promise.resolve(window.app.grantPreviewMedia(path)).catch(() => {
      grants.delete(path)
      return false
    })
    grants.set(path, pending)
  }
  return pending
}

function localFileToMediaUrl(src: string | undefined, port: number): string | undefined {
  if (!src) return src
  const filePath = localFileUrlToPath(src)
  return filePath ? mediaUrlFor(filePath, port) : src
}

/**
 * Resolve markdown media src for display.
 * - local-file → media-server / local-file URL (sync), granted for preview
 * - remote-media → async readProjectFile → the local-file URL of the desktop
 *   copy, which then streams like a local file
 * - http/data → passthrough
 */
export function useResolvedMediaSrc(src: string | undefined): {
  displaySrc: string | undefined
  /** Filesystem path when `src` names a local file, including a remote file's desktop mirror. */
  filePath: string | undefined
  loading: boolean
  failed: boolean
} {
  const port = useMediaServerPort()
  const isRemote = isRemoteMediaUrl(src)
  const [remoteSrc, setRemoteSrc] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(isRemote)
  const [failed, setFailed] = useState(false)
  const localPath = src && !isRemote ? localFileUrlToPath(src) : null
  const [, setGrantVersion] = useState(0)

  // Render at once; a file outside the media roots 403s until granted, then
  // reloads under a new URL (both servers ignore the query).
  useEffect(() => {
    if (!localPath || newlyGranted.has(localPath) || typeof window.app?.grantPreviewMedia !== 'function') return
    let cancelled = false
    void grantOnce(localPath).then((granted) => {
      if (!granted) return
      newlyGranted.add(localPath)
      if (!cancelled) setGrantVersion((v) => v + 1)
    })
    return () => { cancelled = true }
  }, [localPath])

  // A new source restarts resolution during render, before the effect below runs.
  const [resolvingFor, setResolvingFor] = useState(src)
  if (resolvingFor !== src) {
    setResolvingFor(src)
    if (!src || !isRemote) setRemoteSrc(undefined)
    setLoading(!!src && isRemote)
    setFailed(false)
  }

  useEffect(() => {
    if (!src || !isRemoteMediaUrl(src)) return
    let cancelled = false
    void resolveDisplayMediaSrc(src).then((resolved) => {
      if (cancelled) return
      if (!resolved) {
        setRemoteSrc(undefined)
        setFailed(true)
      } else {
        setRemoteSrc(resolved)
        setFailed(false)
      }
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [src])

  if (!src) return { displaySrc: undefined, filePath: undefined, loading: false, failed: false }
  const resolved = isRemote ? remoteSrc : src
  const filePath = resolved ? localFileUrlToPath(resolved) ?? undefined : undefined
  if (isRemote) return { displaySrc: localFileToMediaUrl(remoteSrc, port), filePath, loading, failed }
  const display = localFileToMediaUrl(src, port) ?? src
  const reload = localPath != null && newlyGranted.has(localPath)
  return { displaySrc: reload ? `${display}?granted` : display, filePath, loading: false, failed: false }
}
