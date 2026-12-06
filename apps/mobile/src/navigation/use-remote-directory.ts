import { useRef, useState, type RefObject } from 'react'
import type { RelayClient } from '@superone/relay-client'
import type { RemoteDirectoryEntry } from '../shell-state'
import { listDirectory } from '../node-project-files'

export function useRemoteDirectory(clientRef: RefObject<RelayClient | null>) {
  const [path, setPath] = useState('')
  const [items, setItems] = useState<RemoteDirectoryEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const generation = useRef(0)
  // The project whose host serves the folder; null browses the paired desktop.
  const project = useRef<string | null>(null)
  const pending = useRef<{ client: RelayClient; path: string; project: string | null; promise: Promise<boolean> } | null>(null)
  /** `projectPath` switches the browsed project; omitted, the folder stays in the current one. */
  const load = (nextPath: string, projectPath?: string | null): Promise<boolean> => {
    const client = clientRef.current
    if (!client) return Promise.resolve(false)
    if (projectPath !== undefined) project.current = projectPath
    const scope = project.current
    if (pending.current?.client === client && pending.current.path === nextPath && pending.current.project === scope) return pending.current.promise
    const request = ++generation.current
    setPath(nextPath)
    setItems([])
    setLoading(true)
    setError('')
    const promise = Promise.resolve().then(async () => {
      try {
        const entries = await listDirectory(client, nextPath, scope)
        if (request !== generation.current || client !== clientRef.current) return false
        setItems(entries)
        return true
      } catch (cause) {
        if (request === generation.current) setError(cause instanceof Error ? cause.message : 'Could not load folder')
        return false
      } finally {
        if (request === generation.current) { setLoading(false); pending.current = null }
      }
    })
    pending.current = { client, path: nextPath, project: scope, promise }
    return promise
  }
  /** Re-read the current folder — what pull-to-refresh runs. */
  const reload = (): Promise<boolean> => {
    pending.current = null
    return load(path)
  }
  return { path, items, loading, error, load, reload, project: () => project.current }
}
