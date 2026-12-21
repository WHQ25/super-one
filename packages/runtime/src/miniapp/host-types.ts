import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { arch, platform } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { MiniAppClientInfo, MiniAppHostInfo, MiniAppHostLogEvent } from '@superone/shared/miniapp-types'
import type { MiniAppStoragePaths } from './state'

export interface MiniAppHostStartArgs extends MiniAppStoragePaths {
  environmentId: string
  projectId: string | null
  projectDir: string
  appId: string
  name: string
  appPath: string
  entryPath: string
  background: boolean
  devLogs?: boolean
}

export interface MiniAppSpawnConfig {
  entryModulePath: string
  cwd: string
  env: Record<string, string | undefined>
  execPath: string
  execArgv: string[]
}

export type MiniAppProcessSpawner = (config: MiniAppSpawnConfig) => ChildProcess

export interface MiniAppHostManagerOptions {
  environmentId: string
  version: string
  entryModulePath?: string
  execPath?: string
  execArgv?: string[]
  spawner?: MiniAppProcessSpawner
  disconnectGraceMs?: number
  toolTimeoutMs?: number
  rpcTimeoutMs?: number
  stopGraceMs?: number
  onHostsChanged?: (hosts: MiniAppHostInfo[]) => void
  onHostLog?: (log: MiniAppHostLogEvent) => void
  onEvent?: (
    projectId: string | null,
    appId: string,
    event: { event: string; payload?: unknown; targetClientId?: string },
  ) => void
}

export interface PendingHostCall {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
  clientSessionId?: string
}

export interface ClientAttachment extends MiniAppClientInfo {
  clientSessionId?: string
  disconnectTimer?: ReturnType<typeof setTimeout>
}

export interface HostInstance extends MiniAppHostStartArgs {
  process: ChildProcess
  since: number
  alive: boolean
  ready: boolean
  readyPromise: Promise<void>
  resolveReady(): void
  rejectReady(error: Error): void
  statusText: string
  pendingTools: Map<string, PendingHostCall>
  pendingRpc: Map<string, PendingHostCall>
  clients: Map<string, ClientAttachment>
}

export function defaultEntryModulePath(): string {
  const mjs = fileURLToPath(new URL('./host-entry.mjs', import.meta.url))
  if (existsSync(mjs)) return mjs
  const js = fileURLToPath(new URL('./host-entry.js', import.meta.url))
  if (existsSync(js)) return js
  return fileURLToPath(new URL('./host-entry.ts', import.meta.url))
}

export function defaultExecArgv(entryPath: string): string[] {
  if (entryPath.endsWith('.ts') && !process.versions.bun) {
    return ['--experimental-strip-types']
  }
  return []
}

function mapOs(): string {
  const p = platform()
  if (p === 'darwin' || p === 'linux') return p
  if (p === 'win32') return 'windows'
  return p
}

export function buildHostChildEnv(
  args: MiniAppHostStartArgs,
  fallbackEnvironmentId: string,
  version: string,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    SUPERONE_MINIAPP_APP_ID: args.appId,
    SUPERONE_MINIAPP_ENVIRONMENT_ID: args.environmentId || fallbackEnvironmentId,
    SUPERONE_MINIAPP_PROJECT_ID: args.projectId ?? '',
    SUPERONE_MINIAPP_PROJECT_DIR: args.projectDir,
    SUPERONE_MINIAPP_APP_PATH: args.appPath,
    SUPERONE_MINIAPP_ENTRY_PATH: args.entryPath,
    SUPERONE_MINIAPP_WORKSPACE_STORAGE_PATH: args.workspaceStoragePath,
    SUPERONE_MINIAPP_GLOBAL_STORAGE_PATH: args.globalStoragePath,
    SUPERONE_MINIAPP_VERSION: version,
    SUPERONE_MINIAPP_OS: mapOs(),
    SUPERONE_MINIAPP_ARCH: arch(),
  }
  if (process.versions.electron && env.ELECTRON_RUN_AS_NODE === undefined) {
    env.ELECTRON_RUN_AS_NODE = '1'
  }
  return env
}

export function snapshotHostInstance(instance: HostInstance): MiniAppHostInfo {
  return {
    environmentId: instance.environmentId,
    projectId: instance.projectId,
    appId: instance.appId,
    name: instance.name,
    since: instance.since,
    ready: instance.ready,
    background: instance.background,
    ...(instance.statusText ? { statusText: instance.statusText } : {}),
  }
}

export function sendHostMessage(instance: HostInstance, message: Record<string, unknown>): void {
  if (instance.alive && instance.process.connected) {
    try {
      instance.process.send(message, () => { /* send callback is optional */ })
    } catch { /* host process is already gone */ }
  }
}

export function rejectAllPending(map: Map<string, PendingHostCall>, message: string): void {
  for (const entry of map.values()) {
    clearTimeout(entry.timer)
    entry.reject(new Error(message))
  }
  map.clear()
}

export function terminateHostProcess(instance: HostInstance, stopGraceMs: number): void {
  const child = instance.process
  const forceKill = setTimeout(() => {
    if (child.pid !== undefined) child.kill('SIGKILL')
  }, stopGraceMs)
  forceKill.unref?.()
  child.once('exit', () => clearTimeout(forceKill))
  if (child.connected) {
    try { child.send({ type: 'deactivate' }, () => { }) } catch { child.kill() }
  } else if (child.pid !== undefined) {
    child.kill()
  }
}

export function clearEarlyCancellations(set: Set<string>, instanceKey: string): void {
  const prefix = `${instanceKey}:`
  for (const key of [...set]) {
    if (key.startsWith(prefix)) set.delete(key)
  }
}

export function clearInstanceClients(instance: HostInstance): void {
  for (const client of instance.clients.values()) {
    if (client.disconnectTimer) clearTimeout(client.disconnectTimer)
  }
  instance.clients.clear()
}
