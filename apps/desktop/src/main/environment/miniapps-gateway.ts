import type {
  MiniAppAssetResponse,
  MiniAppDevServerStatus,
  MiniAppHostInfo,
  MiniAppHostLogEvent,
  MiniAppInstallMeta,
  MiniAppInstallResult,
  MiniAppPackResult,
  MiniAppPreviewResult,
  DevRegistryEntry,
  DevRegistryView,
} from '@superone/shared/miniapp-types'
import type {
  MiniAppDevRegistrySetupResult,
  MiniAppDevRegistryUpdateTypesResult,
  MiniAppHostsTopicPayload,
  MiniAppListEntry,
  MiniAppOpenResult,
  MiniAppReadAllowedFileResult,
  MiniAppRpcResult,
  MiniAppsGateway,
  MiniAppTopicEvent,
  MiniAppUploadPackageChunkResult,
} from '@superone/shared/environment/miniapp-rpc'
import { miniAppInstanceId } from '@superone/shared/miniapp-url'
import type { TopicRef } from '@superone/shared/environment/topics'
import type { EnvironmentRpcClient, TopicStream } from './environment-rpc-client'

export function createRpcMiniAppsGateway(
  client: EnvironmentRpcClient,
  resolveEnvironmentId: () => Promise<string>,
): MiniAppsGateway {
  const hostsListeners = new Set<(hosts: MiniAppHostInfo[]) => void>()
  const logListeners = new Set<(log: MiniAppHostLogEvent) => void>()
  const eventListeners = new Map<string, Set<(event: MiniAppTopicEvent) => void>>()
  let stream: TopicStream | null = null
  let opening: Promise<TopicStream | null> | null = null
  let streamEnvId: string | null = null
  const disposed = false

  function currentTopics(environmentId: string): TopicRef[] {
    const topics: TopicRef[] = []
    if (hostsListeners.size > 0 || logListeners.size > 0) {
      topics.push({ kind: 'miniappHosts', environmentId })
    }
    for (const [instanceId, listeners] of eventListeners) {
      if (listeners.size > 0) topics.push({ kind: 'miniapp', environmentId, instanceId })
    }
    return topics
  }

  function handleHostsEvent(payload: MiniAppHostsTopicPayload): void {
    if (payload.type === 'miniapp_hosts_changed') {
      for (const listener of [...hostsListeners]) listener(payload.hosts)
    } else if (payload.type === 'miniapp_host_log') {
      for (const listener of [...logListeners]) listener(payload.log)
    }
  }

  function handleAppEvent(instanceId: string, event: MiniAppTopicEvent): void {
    const listeners = eventListeners.get(instanceId)
    if (!listeners) return
    for (const listener of [...listeners]) listener(event)
  }

  function syncTopics(): void {
    if (disposed) return
    void (async () => {
      const environmentId = streamEnvId ?? (await resolveEnvironmentId().catch(() => null))
      if (!environmentId || disposed) return
      streamEnvId = environmentId
      const topics = currentTopics(environmentId)
      if (topics.length === 0) {
        stream?.close()
        stream = null
        opening = null
        return
      }
      if (stream) {
        await stream.update(topics).catch(() => {})
        return
      }
      if (opening) {
        const opened = await opening.catch(() => null)
        if (opened && !disposed) {
          const latest = currentTopics(environmentId)
          if (latest.length === 0) {
            opened.close()
            if (stream === opened) stream = null
          } else {
            await opened.update(latest).catch(() => {})
          }
        }
        return
      }
      opening = client
        .subscribeEvents(
          { afterSequence: '0', topics },
          {
            onFrame: () => {},
            onMiniAppHosts: handleHostsEvent,
            onMiniApp: handleAppEvent,
            onEnd: () => {
              stream = null
              opening = null
            },
          },
        )
        .then((opened) => {
          stream = opened
          opening = null
          return opened
        })
        .catch(() => {
          opening = null
          return null
        })
      await opening
    })()
  }

  return {
    list: async (input) => (await client.rpc<{ apps: MiniAppListEntry[] }>('miniapp.list', input ?? {})).apps ?? [],
    open: (input) => client.rpc<MiniAppOpenResult>('miniapp.open', input),
    close: async (input) => {
      await client.rpc('miniapp.close', input)
    },
    authorize: async (input) =>
      (await client.rpc<{ authorized: string[] }>('miniapp.authorize', input)).authorized ?? [],
    unauthorize: async (input) => {
      await client.rpc('miniapp.unauthorize', input)
    },
    hostList: async () =>
      (await client.rpc<{ hosts: MiniAppHostInfo[] }>('miniapp.hostList', {})).hosts ?? [],
    hostStop: async (input) => {
      await client.rpc('miniapp.hostStop', input)
    },
    hostRestart: (input) => client.rpc<MiniAppHostInfo>('miniapp.hostRestart', input),
    rpc: async <TResult = unknown>(input: Parameters<MiniAppsGateway['rpc']>[0]) =>
      (await client.rpc<MiniAppRpcResult<TResult>>('miniapp.rpc', input)).result,
    rpcCancel: async (input) => {
      await client.rpc('miniapp.rpcCancel', input)
    },
    readAsset: (input) => client.rpc<MiniAppAssetResponse>('miniapp.readAsset', input),
    devServer: (input) => client.rpc<MiniAppDevServerStatus>('miniapp.devServer', input),
    toolInterceptSubmit: async (input) => {
      await client.rpc('miniapp.toolInterceptSubmit', input)
    },
    toolInterceptCancel: async (input) => {
      await client.rpc('miniapp.toolInterceptCancel', input)
    },
    readAllowedFile: (input) => client.rpc<MiniAppReadAllowedFileResult>('miniapp.readAllowedFile', input),
    uploadPackageChunk: (input) => client.rpc<MiniAppUploadPackageChunkResult>('miniapp.uploadPackageChunk', input),
    preview: (input) => client.rpc<MiniAppPreviewResult>('miniapp.preview', input),
    confirmInstall: (input) => client.rpc<MiniAppInstallResult>('miniapp.confirmInstall', input),
    cancelInstall: async (input) => {
      await client.rpc('miniapp.cancelInstall', input)
    },
    uninstall: async (input) => {
      await client.rpc('miniapp.uninstall', input)
    },
    pack: (input) => client.rpc<MiniAppPackResult>('miniapp.pack', input),
    getInstallMeta: (input) => client.rpc<MiniAppInstallMeta | null>('miniapp.getInstallMeta', input),
    getPreapproved: async (input) =>
      (await client.rpc<{ tools: string[] }>('miniapp.getPreapproved', input)).tools ?? [],
    setPreapproved: async (input) =>
      (await client.rpc<{ tools: string[] }>('miniapp.setPreapproved', input)).tools ?? [],
    devRegistry: {
      list: async () =>
        (await client.rpc<{ entries: DevRegistryView[] }>('miniapp.devRegistry.list', {})).entries ?? [],
      register: (input) => client.rpc<DevRegistryEntry>('miniapp.devRegistry.register', input),
      unregister: async (input) => {
        await client.rpc('miniapp.devRegistry.unregister', input)
      },
      install: async (input) => {
        await client.rpc('miniapp.devRegistry.install', input)
      },
      uninstall: async (input) => {
        await client.rpc('miniapp.devRegistry.uninstall', input)
      },
      setEnabled: async (input) => {
        await client.rpc('miniapp.devRegistry.setEnabled', input)
      },
      setup: (input) => client.rpc<MiniAppDevRegistrySetupResult>('miniapp.devRegistry.setup', input),
      updateTypes: (input) =>
        client.rpc<MiniAppDevRegistryUpdateTypesResult>('miniapp.devRegistry.updateTypes', input),
    },
    onHostsChanged: (handler) => {
      hostsListeners.add(handler)
      syncTopics()
      return () => {
        hostsListeners.delete(handler)
        syncTopics()
      }
    },
    onHostLog: (handler) => {
      logListeners.add(handler)
      syncTopics()
      return () => {
        logListeners.delete(handler)
        syncTopics()
      }
    },
    subscribeEvents: (projectId, appId, handler) => {
      const instanceId = miniAppInstanceId(projectId, appId)
      let listeners = eventListeners.get(instanceId)
      if (!listeners) {
        listeners = new Set()
        eventListeners.set(instanceId, listeners)
      }
      listeners.add(handler)
      syncTopics()
      return () => {
        const set = eventListeners.get(instanceId)
        if (!set) return
        set.delete(handler)
        if (set.size === 0) eventListeners.delete(instanceId)
        syncTopics()
      }
    },
  }
}
