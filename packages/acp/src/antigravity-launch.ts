import type { PermissionMode } from '@superone/shared/agent-types'
import {
  extractAntigravityAuthUrlFromStdoutLine,
  extractAntigravityAuthUrlsFromStderrChunk,
} from './antigravity-oauth-url'
import { prepareAntigravitySpawnContext, type AntigravityGeminiApiProviderConfig } from './antigravity-profile'
import type { SpawnAcpProcessOptions } from './process'

export type AntigravityPermissionLaunchProfile = 'standard' | 'auto' | 'bypass'

export function antigravityPermissionLaunchProfile(
  mode?: PermissionMode | null,
): AntigravityPermissionLaunchProfile {
  if (mode === 'bypassPermissions') return 'bypass'
  if (mode === 'auto') return 'auto'
  return 'standard'
}

export function applyAntigravityPermissionLaunchArgs(
  baseArgs: readonly string[],
  mode?: PermissionMode | null,
): string[] {
  const args = [...baseArgs]
  const profile = antigravityPermissionLaunchProfile(mode)
  if (profile === 'standard') return args
  const flagsToAdd: string[] = []
  if (profile === 'auto' && !args.includes('--sandbox')) {
    flagsToAdd.push('--sandbox')
  }
  if (!args.includes('--dangerously-skip-permissions')) {
    flagsToAdd.push('--dangerously-skip-permissions')
  }
  if (flagsToAdd.length === 0) return args
  const separatorIdx = args.indexOf('--')
  if (separatorIdx >= 0) {
    args.splice(separatorIdx, 0, ...flagsToAdd)
    return args
  }
  args.push(...flagsToAdd)
  return args
}

export interface AntigravityProcessLaunch {
  args: string[]
  /** Launch env over `spawnOptions.baseEnv`. */
  env: Record<string, string>
  /** Isolated profile dir of a managed account, else null (the CLI login). */
  geminiDir: string | null
  spawnOptions: Pick<SpawnAcpProcessOptions, 'baseEnv' | 'onStdoutLine' | 'onStderrData' | 'onExit'>
}

/**
 * Spawn inputs for `agy acp`, shared by desktop and node: the account profile,
 * ambient Google credentials stripped, an isolated temp dir, permission-mode
 * flags, and auth-URL lines kept off the NDJSON stream.
 */
export function prepareAntigravityLaunch(opts: {
  args: readonly string[]
  env?: Record<string, string>
  accountId?: string | null
  geminiApiProvider?: AntigravityGeminiApiProviderConfig
  permissionMode?: PermissionMode | null
  /** Called when the agent prints an interactive login URL. */
  onAuthPrompt?: () => void
}): AntigravityProcessLaunch {
  const spawnCtx = prepareAntigravitySpawnContext({
    accountId: opts.accountId,
    geminiApiProvider: opts.geminiApiProvider,
    extraEnv: opts.env,
  })
  const baseArgs = [...opts.args]
  if (spawnCtx.rootArgs.length > 0) {
    const acpIdx = baseArgs.indexOf('acp')
    if (acpIdx >= 0) baseArgs.splice(acpIdx, 0, ...spawnCtx.rootArgs)
    else baseArgs.unshift(...spawnCtx.rootArgs)
  }
  return {
    args: applyAntigravityPermissionLaunchArgs([...baseArgs, ...spawnCtx.extraArgs], opts.permissionMode),
    env: spawnCtx.extraEnv,
    geminiDir: spawnCtx.geminiDir,
    spawnOptions: {
      baseEnv: spawnCtx.baseEnv,
      onStdoutLine: (line) => {
        if (!extractAntigravityAuthUrlFromStdoutLine(line)) return false
        opts.onAuthPrompt?.()
        return true
      },
      onStderrData: (chunk) => {
        if (extractAntigravityAuthUrlsFromStderrChunk(chunk).length > 0) opts.onAuthPrompt?.()
      },
      onExit: spawnCtx.cleanup,
    },
  }
}
