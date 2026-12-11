import { app, ipcMain } from 'electron'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import type { CodexExperimentService } from './codex-experiment-service'

function localProjectPath(projectPath: unknown): string {
  return typeof projectPath === 'string' && projectPath && !parseRemoteProjectKey(projectPath)
    ? projectPath
    : app.getPath('userData')
}

export function registerCodexVoiceIpc(service: CodexExperimentService): void {
  ipcMain.handle(AgentIpcChannels.CODEX_READ_VOICE_SETTINGS, async (_event, projectPath?: string | null, language?: unknown) =>
    service.readVoiceSettings(localProjectPath(projectPath), language === 'zh' ? 'zh' : 'en'))
  ipcMain.handle(AgentIpcChannels.CODEX_WRITE_VOICE_SETTINGS, async (_event, projectPath: string | null, voice: string) =>
    service.writeVoiceSettings(localProjectPath(projectPath), voice))
}
