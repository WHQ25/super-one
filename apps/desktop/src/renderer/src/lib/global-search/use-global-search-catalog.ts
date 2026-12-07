import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { EnvironmentListItem } from '@superone/shared/environment'
import { parseRemoteProjectKey, remoteProjectKey } from '@superone/shared/remote-resource-key'
import { useAppStore } from '@/stores/app'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { getCachedEnvironmentItems, loadEnvironmentItems } from '@/lib/environment-list'
import { connectionOf, environmentKindOf } from '@/lib/multi-host/environment-kind'
import type {
  GlobalSearchEnvironmentOption,
  GlobalSearchProjectOption,
} from './types'

function hostItemsSignature(items: readonly EnvironmentListItem[]): string {
  return items
    .map((item) => `${item.connectionId}:${item.label}:${item.state}:${String(item.desired ?? '')}`)
    .join('|')
}

export function useGlobalSearchCatalog(open: boolean): {
  environments: GlobalSearchEnvironmentOption[]
  projects: GlobalSearchProjectOption[]
  currentProject: GlobalSearchProjectOption | null
} {
  const { t } = useTranslation()
  const isMac = window.app?.platform === 'darwin'
  const localLabel = isMac ? t('sidebar.thisMac') : t('sidebar.thisPc')
  const recentFolders = useAppStore((s) => s.recentFolders)
  const currentFolder = useAppStore((s) => s.currentFolder)
  const experimentalRemoteNodesEnabled = useAppStore((s) => s.experimentalRemoteNodesEnabled)
  const multiHostBuckets = useMultiHostSidebarStore((s) => s.environments)
  const hostsListed = open && experimentalRemoteNodesEnabled
  const [hostItems, setHostItems] = useState<EnvironmentListItem[]>(() => (
    hostsListed ? (getCachedEnvironmentItems() ?? []) : []
  ))
  const [fallbackRemoteProjects, setFallbackRemoteProjects] = useState<GlobalSearchProjectOption[]>([])

  // Closing the palette (or turning remote nodes off) drops the host list during render.
  const [hostsWereListed, setHostsWereListed] = useState(hostsListed)
  if (hostsWereListed !== hostsListed) {
    setHostsWereListed(hostsListed)
    if (!hostsListed) setHostItems((prev) => (prev.length === 0 ? prev : []))
  }

  useEffect(() => {
    if (!open || !experimentalRemoteNodesEnabled) return
    let cancelled = false
    void loadEnvironmentItems()
      .then((items) => {
        if (cancelled) return
        setHostItems((prev) => (
          hostItemsSignature(prev) === hostItemsSignature(items) ? prev : items
        ))
      })
      .catch(() => {
        if (!cancelled) setHostItems((prev) => (prev.length === 0 ? prev : []))
      })
    return () => {
      cancelled = true
    }
  }, [open, experimentalRemoteNodesEnabled])

  const environments = useMemo<GlobalSearchEnvironmentOption[]>(() => {
    const byId = new Map<string, GlobalSearchEnvironmentOption>()
    byId.set('local', {
      connectionId: 'local',
      label: localLabel,
      kind: 'local',
      connected: true,
    })

    if (experimentalRemoteNodesEnabled) {
      for (const bucket of multiHostBuckets) {
        if (bucket.connectionId === 'local') {
          byId.set('local', {
            connectionId: 'local',
            label: bucket.label || localLabel,
            kind: 'local',
            connected: true,
          })
          continue
        }
        byId.set(bucket.connectionId, {
          connectionId: bucket.connectionId,
          label: bucket.label,
          kind: bucket.kind,
          connected: bucket.connection === 'connected',
          ...(bucket.path ? { path: bucket.path } : {}),
        })
      }
      for (const item of hostItems) {
        if (item.connectionId === 'local' || byId.has(item.connectionId)) continue
        byId.set(item.connectionId, {
          connectionId: item.connectionId,
          label: item.label,
          kind: environmentKindOf(item),
          connected: connectionOf(item) === 'connected',
        })
      }
    }

    return [...byId.values()]
  }, [localLabel, experimentalRemoteNodesEnabled, multiHostBuckets, hostItems])

  const missingConnectedIds = useMemo(() => {
    if (!experimentalRemoteNodesEnabled) return ''
    const coveredConnections = new Set(multiHostBuckets.map((b) => b.connectionId))
    return environments
      .filter((env) => env.connectionId !== 'local' && env.connected && !coveredConnections.has(env.connectionId))
      .map((env) => env.connectionId)
      .sort()
      .join(',')
  }, [experimentalRemoteNodesEnabled, multiHostBuckets, environments])

  const fallbackKey = open ? missingConnectedIds : ''
  const [fallbackFor, setFallbackFor] = useState(fallbackKey)
  if (fallbackFor !== fallbackKey) {
    setFallbackFor(fallbackKey)
    if (!fallbackKey) setFallbackRemoteProjects((prev) => (prev.length === 0 ? prev : []))
  }

  // Keyed on the id list, not on every new `environments` array.
  const fallbackTargets = useEffectEvent((ids: ReadonlySet<string>) => environments.filter((env) => ids.has(env.connectionId)))

  useEffect(() => {
    if (!open || !missingConnectedIds) return
    const targets = fallbackTargets(new Set(missingConnectedIds.split(',')))
    let cancelled = false
    void Promise.allSettled(
      targets.map(async (env) => {
        const listed = await window.environment.listProjects(env.connectionId)
        return listed.map<GlobalSearchProjectOption>((project) => ({
          pathKey: remoteProjectKey(env.connectionId, project.path),
          hostPath: project.path,
          name: project.name,
          connectionId: env.connectionId,
          environmentLabel: env.label,
          projectId: project.projectId,
        }))
      }),
    ).then((results) => {
      if (cancelled) return
      setFallbackRemoteProjects(
        results.flatMap((result) => (result.status === 'fulfilled' ? result.value : [])),
      )
    })
    return () => {
      cancelled = true
    }
  }, [open, missingConnectedIds])

  const projects = useMemo<GlobalSearchProjectOption[]>(() => {
    const byPathKey = new Map<string, GlobalSearchProjectOption>()
    const envLabels = new Map(environments.map((e) => [e.connectionId, e.label]))
    const localEnvLabel = envLabels.get('local') ?? localLabel

    for (const folder of recentFolders) {
      if (parseRemoteProjectKey(folder.path)) continue
      byPathKey.set(folder.path, {
        pathKey: folder.path,
        hostPath: folder.path,
        name: folder.name,
        connectionId: 'local',
        environmentLabel: localEnvLabel,
        projectId: folder.id,
        missing: folder.missing,
      })
    }

    if (experimentalRemoteNodesEnabled) {
      for (const bucket of multiHostBuckets) {
        const label = envLabels.get(bucket.connectionId) ?? bucket.label
        for (const checkout of bucket.checkouts) {
          byPathKey.set(checkout.pathKey, {
            pathKey: checkout.pathKey,
            hostPath: checkout.hostPath,
            name: checkout.name,
            connectionId: checkout.connectionId,
            environmentLabel: label,
            projectId: checkout.projectId,
            missing: checkout.missing,
          })
        }
      }
      for (const project of fallbackRemoteProjects) {
        if (!byPathKey.has(project.pathKey)) {
          byPathKey.set(project.pathKey, project)
        }
      }
    }

    return [...byPathKey.values()]
  }, [environments, localLabel, recentFolders, experimentalRemoteNodesEnabled, multiHostBuckets, fallbackRemoteProjects])

  const currentProject = useMemo(() => {
    if (!currentFolder) return null
    return projects.find((p) => p.pathKey === currentFolder) ?? null
  }, [projects, currentFolder])

  return { environments, projects, currentProject }
}
