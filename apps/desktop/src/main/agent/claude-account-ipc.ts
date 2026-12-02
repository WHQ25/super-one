import { ipcMain } from 'electron'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import { addAccount, cancelSignIn, listAccounts, removeAccount, setDefaultAccount, signInAccount, signOutAccount } from './claude-account-service'
export function registerClaudeAccountIpc(): void {
  ipcMain.handle(AgentIpcChannels.CLAUDE_LIST_ACCOUNTS, (_event, force?: boolean) => listAccounts(force ?? false))
  ipcMain.handle(AgentIpcChannels.CLAUDE_SIGN_IN_ACCOUNT, (_event, email?: string | null, dir?: string) => dir ? signInAccount(dir, email) : addAccount(email))
  ipcMain.handle(AgentIpcChannels.CLAUDE_SIGN_OUT_ACCOUNT, (_event, dir: string) => signOutAccount(dir))
  ipcMain.handle(AgentIpcChannels.CLAUDE_REMOVE_ACCOUNT, (_event, dir: string) => removeAccount(dir))
  ipcMain.handle(AgentIpcChannels.CLAUDE_SET_DEFAULT_ACCOUNT, (_event, dir: string | null) => setDefaultAccount(dir))
  ipcMain.handle(AgentIpcChannels.CLAUDE_CANCEL_SIGN_IN, () => cancelSignIn())
  ipcMain.handle(
    AgentIpcChannels.ENVIRONMENT_CLAUDE_SET_DEFAULT_ACCOUNT,
    async (_e, connectionId: string, credentialDir: string | null) => {
      const { getEnvironmentHost } = await import('../environment')
      await getEnvironmentHost().setRemoteDefaultClaudeAccount(connectionId, credentialDir)
    },
  )
}
