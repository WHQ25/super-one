import { ipcMain } from 'electron'
import {
  ANTIGRAVITY_AUTH_CHANNEL,
  type AntigravityAuthRequest,
} from '@superone/shared/antigravity-auth'
import { AntigravityAuthService, type AntigravityAuthServiceDeps } from './antigravity-auth-service'

export function registerAntigravityAuthIpc(deps: Pick<AntigravityAuthServiceDeps, 'onCredentialsChanged'>): void {
  const service = new AntigravityAuthService(deps)
  ipcMain.handle(ANTIGRAVITY_AUTH_CHANNEL, (_event, request: AntigravityAuthRequest) =>
    service.handle(request),
  )
}
