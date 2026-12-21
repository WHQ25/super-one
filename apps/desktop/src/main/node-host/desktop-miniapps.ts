import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MiniAppRuntime } from '@superone/runtime/miniapp'
import type { ProjectsPort } from '@superone/runtime/server'

function resolveDesktopMiniAppEntryPath(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidate = join(here, 'miniapp-host-entry.js')
  return existsSync(candidate) ? candidate : undefined
}

export function resolveDesktopMiniAppSharedDtsDir(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidate = join(here, 'miniapp-dts')
  return existsSync(join(candidate, 'miniapp-host-api.d.ts')) ? candidate : undefined
}

export function createDesktopMiniAppRuntime(opts: {
  environmentId: string
  superoneHome: string
  appVersion: string
  projects: ProjectsPort
  onToolInterceptSubmit?: (sessionId: string, callId: string, userInput: Record<string, unknown>) => void | Promise<void>
  onToolInterceptCancel?: (sessionId: string, callId: string, reason?: string) => void | Promise<void>
}): MiniAppRuntime {
  const entryModulePath = resolveDesktopMiniAppEntryPath()
  const sharedDtsDir = resolveDesktopMiniAppSharedDtsDir()
  return new MiniAppRuntime({
    environmentId: opts.environmentId,
    superoneHome: opts.superoneHome,
    version: opts.appVersion,
    resolveProjectDir: (projectId) => opts.projects.get(projectId)?.path ?? null,
    listProjectDirs: () => opts.projects.list().map((project) => project.path),
    ...(sharedDtsDir ? { sharedDtsDir } : {}),
    ...(entryModulePath ? { hostManager: { entryModulePath } } : {}),
    ...(opts.onToolInterceptSubmit ? { onToolInterceptSubmit: opts.onToolInterceptSubmit } : {}),
    ...(opts.onToolInterceptCancel ? { onToolInterceptCancel: opts.onToolInterceptCancel } : {}),
  })
}
