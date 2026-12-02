import { claudeAccountCredentialDir } from '@superone/shared/agent-types'
import { loadClaudeCredentials, silentLog, type UsageLog } from '../usage'
import type { ClaudeAccountStore } from './claude-account-store'

/** A subscription selection takes precedence over inherited API credentials. */
export function claudeSubscriptionAuthEnv(dir: string | null, env: NodeJS.ProcessEnv): Record<string, string> {
  return {
    CLAUDE_SECURESTORAGE_CONFIG_DIR: dir ?? env.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? env.CLAUDE_CONFIG_DIR ?? '',
    ...(dir ? { CLAUDE_CONFIG_DIR: dir } : {}),
    ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_BASE_URL: '',
    CLAUDE_CODE_OAUTH_TOKEN: dir ? '' : env.CLAUDE_CODE_OAUTH_TOKEN ?? '',
    CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_USE_VERTEX: '0', CLAUDE_CODE_USE_FOUNDRY: '0',
  }
}

export function claudeAccountSessionEnv(
  store: ClaudeAccountStore,
  providerId: string,
  env: NodeJS.ProcessEnv,
  log: UsageLog = silentLog,
): Record<string, string> {
  const dir = claudeAccountCredentialDir(providerId)
  if (dir) {
    store.assertManaged(dir)
    const known = store.get(dir)
    if (!loadClaudeCredentials(dir, log)?.oauth.accessToken || known?.account.loggedIn === false) {
      throw new Error('Please sign in to this Claude account before continuing')
    }
    if (known?.ownerIdentity && !known.account.identityKey) {
      throw new Error('Unable to verify this Claude account. Refresh accounts before continuing.')
    }
    store.prepareSessionHome(dir)
  }
  return claudeSubscriptionAuthEnv(dir, env)
}
