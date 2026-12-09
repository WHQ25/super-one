import { describe, expect, it, vi } from 'vitest'
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk'

const mocks = vi.hoisted(() => ({
  listMcpConfigs: vi.fn(() => [{ name: 'user-gh', command: 'gh' }]),
  getSuperoneMcpStdioConfig: vi.fn((sid: string) => ({ command: '/node', args: [], env: { SID: sid } })),
  ensureAntigravityGlobalSuperoneMcpConfig: vi.fn(() => true),
  extractSuperoneSessionEnv: vi.fn(() => ({ SUPERONE_MCP_SESSION_ID: 'sid-1' })),
  decideAcpPermission: vi.fn(() => ({ kind: 'prompt' })),
  getUnsavedBuffer: vi.fn(() => 'draft'),
  pushBashOutput: vi.fn(),
  noteAcpTaskLifecycle: vi.fn(),
  noteParentMainThreadCall: vi.fn(),
  clearMainThreadSessionGuard: vi.fn(),
}))

vi.mock('../mcp/mcp-config-service', () => ({ listMcpConfigs: mocks.listMcpConfigs }))
vi.mock('../mcp/superone-mcp-stdio-state', () => ({
  getSuperoneMcpHttpConfig: () => null,
  getSuperoneMcpStdioConfig: mocks.getSuperoneMcpStdioConfig,
}))
vi.mock('./antigravity-mcp-config', () => ({
  ensureAntigravityGlobalSuperoneMcpConfig: mocks.ensureAntigravityGlobalSuperoneMcpConfig,
  extractSuperoneSessionEnv: mocks.extractSuperoneSessionEnv,
}))
vi.mock('./acp-permission-preapprove', () => ({ decideAcpPermission: mocks.decideAcpPermission }))
vi.mock('./acp-unsaved-buffer', () => ({ getUnsavedBuffer: mocks.getUnsavedBuffer }))
vi.mock('../bash-output-watcher', () => ({ pushBashOutput: mocks.pushBashOutput }))
vi.mock('../mcp/main-thread-session-guard', () => ({
  noteAcpTaskLifecycle: mocks.noteAcpTaskLifecycle,
  noteParentMainThreadCall: mocks.noteParentMainThreadCall,
  clearMainThreadSessionGuard: mocks.clearMainThreadSessionGuard,
}))

import { desktopAcpRuntimeHost as host } from './desktop-acp-runtime'

const PARAMS = { sessionId: 's', toolCall: { toolCallId: 't' }, options: [] } as unknown as RequestPermissionRequest

describe('desktopAcpRuntimeHost', () => {
  it('reads MCP configs and the SuperOne bridge from desktop', () => {
    expect(host.mcp.listConfigs('/proj')).toEqual([{ name: 'user-gh', command: 'gh' }])
    expect(mocks.listMcpConfigs).toHaveBeenCalledWith('/proj')
    expect(host.mcp.superoneStdioConfig('sid-1')?.env).toEqual({ SID: 'sid-1' })
  })

  it('registers the SuperOne MCP in agy and returns its env', () => {
    expect(host.prepareAntigravitySuperoneMcp('sid-1', '/gemini')).toEqual({ SUPERONE_MCP_SESSION_ID: 'sid-1' })
    expect(mocks.ensureAntigravityGlobalSuperoneMcpConfig).toHaveBeenCalledWith(
      expect.objectContaining({ command: '/node' }), undefined, undefined, '/gemini',
    )
    mocks.ensureAntigravityGlobalSuperoneMcpConfig.mockReturnValueOnce(false)
    expect(host.prepareAntigravitySuperoneMcp('sid-1', null)).toBeNull()
  })

  it('pre-decides only what desktop does not leave to the prompt', () => {
    expect(host.preDecidesPermission(PARAMS)).toBe(false)
    mocks.decideAcpPermission.mockReturnValueOnce({ kind: 'deny' })
    expect(host.preDecidesPermission(PARAMS)).toBe(true)
  })

  it('forwards unsaved buffers, Bash output and the main-thread guard', () => {
    expect(host.getUnsavedBuffer('/proj/a.ts')).toBe('draft')
    host.pushBashOutput('tool-1', 'out', true)
    expect(mocks.pushBashOutput).toHaveBeenCalledWith('tool-1', 'out', true)
    const event = { type: 'task_started', taskId: 'x' } as never
    host.mainThreadGuard.noteTaskLifecycle('sid-1', event)
    host.mainThreadGuard.noteParentCall('sid-1', 'call-1', 'terminal_tabs')
    host.mainThreadGuard.clear('sid-1')
    expect(mocks.noteAcpTaskLifecycle).toHaveBeenCalledWith('sid-1', event)
    expect(mocks.noteParentMainThreadCall).toHaveBeenCalledWith('sid-1', 'call-1', 'terminal_tabs')
    expect(mocks.clearMainThreadSessionGuard).toHaveBeenCalledWith('sid-1')
  })
})
