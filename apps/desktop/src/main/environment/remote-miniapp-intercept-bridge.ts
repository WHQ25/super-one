import { SESSION_DURABLE_EVENT, type EnvironmentEventEnvelope } from '@superone/shared/environment'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import { registerMiniAppOrigin } from '../miniapp/miniapp-origin-registry'

export async function forwardRemoteMiniAppInterceptEvent(
  connectionId: string,
  sessionId: string,
  projectPath: string,
  envelope: EnvironmentEventEnvelope,
): Promise<boolean> {
  if (envelope.eventType === SESSION_DURABLE_EVENT.miniappToolInterceptOpen) {
    const p = (envelope.payload ?? {}) as Record<string, unknown>
    const callId = typeof p.callId === 'string' ? p.callId : ''
    const appId = typeof p.appId === 'string' ? p.appId : ''
    const toolName = typeof p.toolName === 'string' ? p.toolName : ''
    const template = typeof p.template === 'string' ? p.template : ''
    const templatePath = typeof p.templatePath === 'string' ? p.templatePath : ''
    const environmentId = typeof p.environmentId === 'string' && p.environmentId.length > 0 ? p.environmentId : connectionId
    const projectId = typeof p.projectId === 'string' ? p.projectId : null
    if (!callId || !appId || !templatePath) return false
    registerMiniAppOrigin({
      environmentId,
      projectId,
      appId,
      loopbackConnectionId: connectionId,
      loopbackTunnelV1: true,
    })
    const { BrowserWindow } = await import('electron')
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_OPEN, {
          callId,
          environmentId,
          projectId,
          sessionId,
          appId,
          projectDir: projectPath,
          toolName,
          agentInput: (p.agentInput && typeof p.agentInput === 'object') ? p.agentInput : {},
          template,
          templatePath,
        })
      }
    }
    return true
  }
  if (envelope.eventType === SESSION_DURABLE_EVENT.miniappToolInterceptClear) {
    const p = (envelope.payload ?? {}) as Record<string, unknown>
    const callIds = Array.isArray(p.callIds)
      ? p.callIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : typeof p.callId === 'string' && p.callId.length > 0
        ? [p.callId]
        : []
    if (callIds.length === 0) return false
    const { BrowserWindow } = await import('electron')
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(AgentIpcChannels.MINIAPP_TOOL_INTERCEPT_CLEAR, projectPath, callIds)
      }
    }
    return true
  }
  return false
}
