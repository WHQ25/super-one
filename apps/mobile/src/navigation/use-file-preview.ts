import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { File, Paths } from 'expo-file-system'
import { MAX_DOWNLOAD_BYTES, type HttpGet, type RelayClient, type TransportKind } from '@superone/relay-client'
import type { MediaProviderLabel, ReadDesktopFileError, ReadDesktopFileResponse } from '@superone/shared/agent-types'
import { isUnservedMethod } from '@superone/shared/environment/transcript-window'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { hydratePreviewFromCache, hydrateTransferFromCache, persistPreviewToCache } from '../file-preview-cache'
import { getFilePreviewCache } from '../file-preview-cache-store'
import {
  completeTransfer,
  decodeInlineBase64,
  imagePreviewState,
  mapTransferProgress,
  mermaidPreviewState,
  previewFileName,
  reducePreviewResponse,
  safeCacheFileName,
  type FilePreviewState,
} from '../file-preview-state'
import { requestMediaProviderLabels, type ImageGenerationPorts } from '../image-generation-ports'
import type { ImagePreviewTarget } from '../image-preview-state'
import { loadInlineImage } from '../inline-images'
import { resolveRemoteFilePath } from '../shell-state'
import { hostFileRpc, projectRpc } from '../project-rpc'
import { randomId } from '../ids'
import type { CachedDownload } from '../mcp-app-downloads'
import { useLatestRef } from '../use-latest-ref'

/** How long the phone waits for text or metadata; inline text is at most 512 KiB. */
const PREVIEW_REQUEST_TIMEOUT_MS = 60_000
/** How long a full transfer may take end to end, including the relay staging. */
const TRANSFER_TIMEOUT_MS = 180_000
/** How often the transfer card may repaint while bytes arrive. */
const PROGRESS_THROTTLE_MS = 80
/** Unpaired fallback; connected downloads go through `file-preview-cache`. */
const CACHE_DIRECTORY = 'file-preview'

function persistTransferBytes(
  transfer: Extract<FilePreviewState, { kind: 'transfer' }>,
  pairingId: string | null,
  bytes: Uint8Array,
): string {
  if (pairingId) {
    return getFilePreviewCache().put(
      { pairingId, path: transfer.path, size: transfer.size, modifiedAt: transfer.modifiedAt ?? 0 },
      transfer.name,
      bytes,
    )
  }
  const file = new File(Paths.cache, CACHE_DIRECTORY, safeCacheFileName(randomId(), transfer.name))
  file.create({ overwrite: true, intermediates: true })
  file.write(bytes)
  return file.uri
}

/**
 * React Native's fetch does not reliably expose a readable body, so the
 * transfer card's bar is driven from XMLHttpRequest progress events.
 */
const xhrGet: HttpGet = (url, onProgress) => new Promise((resolve, reject) => {
  const xhr = new XMLHttpRequest()
  xhr.open('GET', url)
  xhr.responseType = 'arraybuffer'
  xhr.onprogress = (event) => {
    onProgress?.(event.loaded, event.lengthComputable ? event.total : 0)
  }
  xhr.onload = () => {
    const buffer = xhr.response instanceof ArrayBuffer ? xhr.response : new ArrayBuffer(0)
    resolve({
      ok: xhr.status >= 200 && xhr.status < 300,
      status: xhr.status,
      arrayBuffer: async () => buffer,
    })
  }
  xhr.onerror = () => reject(new Error('Download failed'))
  xhr.onabort = () => reject(new Error('Download cancelled'))
  xhr.send()
})

export type FilePreviewPorts = {
  clientRef: RefObject<RelayClient | null>
  transport: TransportKind | null
  project: { path: string } | null
  sessionId: string | null
  /** Active paired desktop; preview bytes live in this bucket until Forget. */
  pairingId: string | null
}

/** A file already on the phone, as the page its type opens: a finished transfer. */
function downloadedState(file: CachedDownload): FilePreviewState {
  return completeTransfer({ kind: 'transfer', path: file.name, name: file.name, size: file.size, mimeType: file.mimeType, needsConfirm: false, phase: 'idle' }, file.localUri)
}

/**
 * The fullscreen preview's state and the RPCs behind it.
 *
 * `open` takes a desktop path — from a file chip or a Files row — and asks the
 * host for the bytes if they are small or the metadata if they are not, in one
 * `read_desktop_file` round-trip. Small text and small relay binaries land
 * inline; a LAN transfer then starts on its own; a larger relay transfer waits
 * for `startTransfer`, which the Download button calls — that is the
 * confirmation R2 staging asks for. Finished bytes stay on the phone for this
 * pairing across disconnects until Forget, capped at 512 MB, so the same file is
 * not downloaded twice. `showImage` takes a picture the transcript already
 * painted and opens it without any transfer at all. `showMermaid` does the
 * same for a rendered diagram, on a page of its own so pinch-zoom cannot
 * scale the chat WebView.
 *
 * A page opened from inside another — a Markdown file's diagram, picture or
 * linked file — stacks on it: `back` returns there, `close` leaves them all.
 */
export function useFilePreview(ports: FilePreviewPorts) {
  const [state, setStateValue] = useState<FilePreviewState | null>(null)
  // Mirrors `state` so callbacks can read the latest value without re-binding.
  const stateRef = useRef<FilePreviewState | null>(null)
  const setState = useCallback((next: FilePreviewState | null) => {
    stateRef.current = next
    setStateValue(next)
  }, [])
  // Only the newest open() may write its answer back; an older one that resolves
  // late — or one the user has since closed — must not overwrite the page.
  const generation = useRef(0)
  /**
   * Pages under the current one, oldest first. Replaced, never mutated: the
   * modal keeps covered Markdown documents mounted from this list.
   */
  const history = useRef<FilePreviewState[]>([])
  // Mirrors `history` for the modal, which renders the covered pages.
  const [covered, setCovered] = useState<FilePreviewState[]>([])
  const setHistory = useCallback((next: FilePreviewState[]) => {
    history.current = next
    setCovered(next)
  }, [])
  const portsRef = useLatestRef(ports)
  const activeProjectPathRef = useRef<string | null>(null)

  const startTransfer = useCallback(async (target?: Extract<FilePreviewState, { kind: 'transfer' }>) => {
    const { clientRef, project, sessionId, pairingId } = portsRef.current
    const client = clientRef.current
    const current = stateRef.current
    const transfer = target ?? (current?.kind === 'transfer' ? current : null)
    const effectiveProjectPath = activeProjectPathRef.current ?? project?.path ?? null
    if (!transfer || transfer.phase !== 'idle' || !client || !effectiveProjectPath) return
    const cached = hydrateTransferFromCache(transfer, pairingId, getFilePreviewCache())
    if (cached !== transfer) {
      setState(cached)
      return
    }
    const mine = generation.current
    setState({ ...transfer, phase: 'downloading', receivedBytes: 0 })
    let lastProgress = 0
    const reportProgress = (received: number, total: number, knownSize: number) => {
      const now = Date.now()
      if (now - lastProgress < PROGRESS_THROTTLE_MS && !(total > 0 && received >= total)) return
      lastProgress = now
      if (generation.current !== mine) return
      setState({
        ...transfer,
        phase: 'downloading',
        receivedBytes: mapTransferProgress(received, total, knownSize),
      })
    }
    let next: FilePreviewState
    try {
      const response = await hostFileRpc(client, effectiveProjectPath, 'files.read', {
        ...(sessionId ? { sessionId } : {}),
        ...(transfer.root ? { root: transfer.root } : {}),
        path: transfer.path,
        maxBytes: MAX_DOWNLOAD_BYTES,
        preferInline: true,
      }, { timeoutMs: TRANSFER_TIMEOUT_MS }) as ReadDesktopFileResponse | ReadDesktopFileError
      if (!response.ok) throw new Error(response.message ?? response.error)
      let bytes: Uint8Array
      if ('base64' in response) bytes = decodeInlineBase64(response.base64, response.size)
      else if ('url' in response) bytes = await client.downloadDesktopFile(response, xhrGet, (received, total) => reportProgress(received, total, response.size))
      else throw new Error('desktop returned metadata without file data')
      if (generation.current !== mine) return
      if (portsRef.current.pairingId !== pairingId) return
      const downloaded = {
        ...transfer,
        size: bytes.byteLength,
        mimeType: response.mimeType,
        modifiedAt: response.modifiedAt,
      }
      next = completeTransfer(downloaded, persistTransferBytes(downloaded, pairingId, bytes))
    } catch (error) {
      next = { kind: 'error', path: transfer.path, name: transfer.name, message: error instanceof Error ? error.message : 'download failed', ...(transfer.root ? { root: transfer.root } : {}) }
    }
    if (generation.current !== mine) return
    setState(next)
  }, [portsRef, setState])

  /**
   * Keep the open page to come back to. With the preview up, the transcript and
   * the Files list are covered, so a new page can only come from this one. A
   * page still loading is being replaced, not left.
   */
  const pushCurrent = useCallback(() => {
    const current = stateRef.current
    if (current && current.kind !== 'loading') setHistory([...history.current, current])
  }, [setHistory])

  const load = useCallback(async (path: string, line?: number, root?: string, projectPathOverride?: string) => {
    const { clientRef, transport, project, sessionId, pairingId } = portsRef.current
    const client = clientRef.current
    const effectiveProjectPath = projectPathOverride ?? project?.path ?? null
    if (!client || !effectiveProjectPath) throw new Error('no active project')
    activeProjectPathRef.current = effectiveProjectPath
    const hostProjectRoot = parseRemoteProjectKey(effectiveProjectPath)?.path ?? effectiveProjectPath
    const target = resolveRemoteFilePath(hostProjectRoot, path)
    const loading: Extract<FilePreviewState, { kind: 'loading' }> = {
      kind: 'loading', path: target, name: previewFileName(target), ...(line != null ? { line } : {}), ...(root ? { root } : {}),
    }
    const mine = ++generation.current
    setState(loading)
    const read = async (preferInline: boolean, statOnly: boolean): Promise<ReadDesktopFileResponse | ReadDesktopFileError> => {
      try {
        return await hostFileRpc<ReadDesktopFileResponse | ReadDesktopFileError>(client, effectiveProjectPath, 'files.read', {
          ...(sessionId ? { sessionId } : {}),
          ...(root ? { root } : {}),
          path: target,
          maxBytes: MAX_DOWNLOAD_BYTES,
          preferInline,
          statOnly,
        }, { timeoutMs: PREVIEW_REQUEST_TIMEOUT_MS })
      } catch (error) {
        if (!isUnservedMethod(error)) throw error
        const rootPrefix = `${hostProjectRoot.replace(/\/+$/, '')}/`
        const relativePath = target.startsWith(rootPrefix) ? target.slice(rootPrefix.length) : path
        const wsFile = await projectRpc<{ content?: string; size?: number; mtimeMs?: number; tooLarge?: boolean }>(
          client,
          effectiveProjectPath,
          'workspace.readFile',
          { relativePath },
          { timeoutMs: PREVIEW_REQUEST_TIMEOUT_MS },
        )
        if (wsFile.tooLarge) return { ok: false, error: 'too_large', message: 'File is too large to preview' }
        const size = typeof wsFile.size === 'number' ? wsFile.size : 0
        const bytes = typeof wsFile.content === 'string' && wsFile.content.length > 0
          ? decodeInlineBase64(wsFile.content, size)
          : new Uint8Array(0)
        const text = new TextDecoder('utf-8').decode(bytes)
        return {
          ok: true,
          inline: true,
          name: loading.name,
          text,
          size: size || bytes.byteLength,
          mimeType: 'text/plain',
          modifiedAt: typeof wsFile.mtimeMs === 'number' ? wsFile.mtimeMs : 0,
        }
      }
    }
    let next: FilePreviewState
    try {
      const cache = getFilePreviewCache()
      const stat = await read(true, true)
      if (generation.current !== mine) return
      if (pairingId && stat.ok) {
        const hit = hydratePreviewFromCache(loading, stat, pairingId, cache)
        if (hit) {
          setState(hit)
          return
        }
      }
      const response = stat
      if (generation.current !== mine) return
      if (portsRef.current.pairingId !== pairingId) return
      next = reducePreviewResponse(loading, response, transport)
      if (response.ok) persistPreviewToCache(next, pairingId, response, cache)
      if (next.kind === 'transfer' && next.inlineBase64 && next.phase === 'idle') {
        const bytes = decodeInlineBase64(next.inlineBase64, next.size)
        if (generation.current !== mine) return
        if (portsRef.current.pairingId !== pairingId) return
        next = completeTransfer(next, persistTransferBytes(next, pairingId, bytes))
      }
    } catch (error) {
      next = { kind: 'error', path: target, name: loading.name, message: error instanceof Error ? error.message : 'failed to read file', ...(root ? { root } : {}) }
    }
    if (generation.current !== mine) return
    setState(next)
    if (next.kind === 'transfer' && next.phase === 'idle' && !next.needsConfirm && !next.inlineBase64) void startTransfer(next)
  }, [portsRef, setState, startTransfer])

  const open = useCallback((path: string, line?: number, root?: string, projectPathOverride?: string) => {
    pushCurrent()
    return load(path, line, root, projectPathOverride)
  }, [pushCurrent, load])

  const showImage = useCallback((target: ImagePreviewTarget) => {
    generation.current++
    pushCurrent()
    setState(imagePreviewState(target))
  }, [pushCurrent, setState])

  const showMermaid = useCallback((svg: string) => {
    generation.current++
    pushCurrent()
    setState(mermaidPreviewState(svg))
  }, [pushCurrent, setState])

  /** Files an MCP App View downloaded, already on the phone: each a finished transfer, the last on top. */
  const showDownloads = useCallback((files: readonly CachedDownload[]) => {
    generation.current++
    for (const file of files) {
      pushCurrent()
      setState(downloadedState(file))
    }
  }, [pushCurrent, setState])

  /** What a failed `showLocalFile` page retries with. */
  const localFetch = useRef<{ page: FilePreviewState; fetch: () => Promise<CachedDownload> } | null>(null)

  /**
   * A file `fetch` puts on the phone itself (a chat attachment's original):
   * the page opens loading at once and fails in place, its retry fetching again.
   */
  const showLocalFile = useCallback(async (name: string, fetch: () => Promise<CachedDownload>, stack = true) => {
    const mine = ++generation.current
    if (stack) pushCurrent()
    setState({ kind: 'loading', path: name, name })
    let next: FilePreviewState
    try {
      next = downloadedState(await fetch())
    } catch (error) {
      next = { kind: 'error', path: name, name, message: error instanceof Error ? error.message : String(error) }
      localFetch.current = { page: next, fetch }
    }
    if (generation.current !== mine) return
    setState(next)
  }, [pushCurrent, setState])

  const back = useCallback(() => {
    generation.current++
    const previous = history.current.at(-1) ?? null
    setHistory(history.current.slice(0, -1))
    setState(previous)
  }, [setHistory, setState])

  const close = useCallback(() => {
    generation.current++
    setHistory([])
    setState(null)
  }, [setHistory, setState])

  const retry = useCallback(() => {
    const current = stateRef.current
    if (!current || current.kind === 'image' || current.kind === 'mermaid') return
    if (localFetch.current?.page === current) {
      void showLocalFile(current.name, localFetch.current.fetch, false)
      return
    }
    // load() only throws before the page shows anything; the page has a state for it.
    load(current.path, 'line' in current ? current.line : undefined, 'root' in current ? current.root : undefined, activeProjectPathRef.current ?? undefined)
      .catch((error) => setState({ kind: 'error', path: current.path, name: current.name, message: error instanceof Error ? error.message : String(error), ...('root' in current && current.root ? { root: current.root } : {}) }))
  }, [load, setState, showLocalFile])

  const confirmTransfer = useCallback(() => { void startTransfer() }, [startTransfer])

  // The catalogue is asked for once per pairing: labels only change when the
  // user edits providers on the desktop, and the panel is opened far more often.
  const providerLabels = useRef<{ pairingId: string | null; promise: Promise<MediaProviderLabel[]> } | null>(null)
  const generationPorts = useMemo<ImageGenerationPorts>(() => ({
    async loadImage(path) {
      const client = portsRef.current.clientRef.current
      const project = portsRef.current.project
      if (!client || !project) return null
      const result = await loadInlineImage({
        host: client, transport: portsRef.current.transport, projectPath: project.path,
        sessionId: portsRef.current.sessionId, path, confirmed: false,
      })
      return 'dataUri' in result ? result.dataUri : null
    },
    listMediaProviders() {
      const client = portsRef.current.clientRef.current
      if (!client) return Promise.resolve([])
      const pairingId = portsRef.current.pairingId
      if (providerLabels.current?.pairingId !== pairingId) {
        const promise = requestMediaProviderLabels(client).catch(() => {
          providerLabels.current = null
          return []
        })
        providerLabels.current = { pairingId, promise }
      }
      return providerLabels.current.promise
    },
  }), [portsRef])

  return { state, covered, open, showImage, showMermaid, showDownloads, showLocalFile, back, close, startTransfer: confirmTransfer, retry, generationPorts }
}
