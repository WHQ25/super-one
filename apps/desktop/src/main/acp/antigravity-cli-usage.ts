import { copyFileSync, existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { ProviderRateLimits } from '@superone/shared/agent-types'
import { antigravityAccountId, isAntigravityAccountProvider } from '@superone/shared/antigravity-auth'
import { resolveDesktopAntigravityLaunch } from '../harness/antigravity-launch'
import { ensureShellPath } from '../shell-path'
import {
  antigravityAccountStore,
  extractAntigravityAuthUrlsFromStderrChunk,
  isAccountAuthSatisfied,
  prepareAntigravitySpawnContext,
} from '@superone/acp/antigravity-profile'
import {
  isAntigravityAuthPrompt,
  readAntigravityCliUsage,
  type AntigravityUsageCliRun,
} from '@superone/runtime/usage'

export { ANTIGRAVITY_USAGE_CLI_ARGS, clearAntigravityUsageCache, parseAntigravityCliUsageOutput } from '@superone/runtime/usage'

function linkDirectory(linkPath: string, targetPath: string): void {
  const dirType = process.platform === 'win32' ? 'junction' : 'dir'
  try {
    const st = lstatSync(linkPath)
    if (st.isSymbolicLink() && resolve(dirname(linkPath), readlinkSync(linkPath)) === targetPath) return
    if (st.isSymbolicLink()) unlinkSync(linkPath)
    else return
  } catch {
    void 0
  }
  symlinkSync(targetPath, linkPath, dirType)
}

function linkOrCopyFile(linkPath: string, targetPath: string): void {
  if (!existsSync(targetPath)) return
  if (process.platform === 'win32') {
    copyFileSync(targetPath, linkPath)
    return
  }
  try {
    const st = lstatSync(linkPath)
    if (st.isSymbolicLink() && resolve(dirname(linkPath), readlinkSync(linkPath)) === targetPath) return
    if (st.isSymbolicLink()) unlinkSync(linkPath)
    else return
  } catch {
    void 0
  }
  symlinkSync(targetPath, linkPath, 'file')
}

export function ensureAntigravityCliHome(profileDir: string): string {
  const cliHome = join(profileDir, 'cli-home')
  const geminiDir = join(cliHome, '.gemini')
  const acpDir = join(profileDir, 'antigravity-acp')
  mkdirSync(acpDir, { recursive: true, mode: 0o700 })
  mkdirSync(join(geminiDir, 'config'), { recursive: true, mode: 0o700 })
  linkDirectory(join(geminiDir, 'antigravity-cli'), acpDir)
  linkOrCopyFile(join(geminiDir, 'oauth_creds.json'), join(profileDir, 'oauth_creds.json'))
  linkOrCopyFile(join(geminiDir, 'settings.json'), join(profileDir, 'settings.json'))
  return cliHome
}

export interface AntigravityUsageReadDeps {
  customHome?: string
  now?: () => number
  ensurePath?: () => Promise<void>
  resolveLaunch?: () => { command: string } | null
  runCli?: (opts: AntigravityUsageCliRun) => Promise<string | null>
}

function resolveRequestedAccountId(apiProviderId?: string | null): { valid: boolean; accountId: string | null } {
  if (!apiProviderId) return { valid: true, accountId: null }
  if (!isAntigravityAccountProvider(apiProviderId)) return { valid: false, accountId: null }
  try {
    return { valid: true, accountId: antigravityAccountId(apiProviderId) }
  } catch {
    return { valid: false, accountId: null }
  }
}

export async function readAntigravityRateLimits(
  force = false,
  apiProviderId?: string | null,
  deps: AntigravityUsageReadDeps = {},
): Promise<ProviderRateLimits | null> {
  const { valid, accountId } = resolveRequestedAccountId(apiProviderId)
  if (!valid) return null

  const customHome = deps.customHome
  const account = antigravityAccountStore(customHome).get(accountId)
  if (account.authMethod !== 'oauth-personal' && account.authMethod !== 'oauth-business') {
    return null
  }
  if (account.profileDir !== null && !isAccountAuthSatisfied(account, customHome)) {
    return null
  }

  return readAntigravityCliUsage({
    cacheKey: `${customHome ?? ''}::${account.id}`,
    force,
    account: { label: account.label, email: account.email },
    now: deps.now,
    runCli: deps.runCli,
    launch: async () => {
      await (deps.ensurePath ?? ensureShellPath)()
      const launch = (deps.resolveLaunch ?? resolveDesktopAntigravityLaunch)()
      if (!launch) return null
      const spawnCtx = prepareAntigravitySpawnContext({ accountId: account.id, customHome })
      const env: NodeJS.ProcessEnv = { ...spawnCtx.baseEnv, ...spawnCtx.extraEnv }
      if (account.profileDir) {
        let cliHome: string
        try { cliHome = ensureAntigravityCliHome(account.profileDir) } catch (error) {
          spawnCtx.cleanup()
          throw error
        }
        env.HOME = cliHome
        if (process.platform === 'win32') env.USERPROFILE = cliHome
      }
      return {
        command: launch.command,
        cwd: account.profileDir ?? homedir(),
        env,
        isAuthPrompt: (chunk) => extractAntigravityAuthUrlsFromStderrChunk(chunk).length > 0 || isAntigravityAuthPrompt(chunk),
        cleanup: () => spawnCtx.cleanup(),
      }
    },
  })
}
