import { beforeEach, describe, expect, it, vi } from 'vitest'
import { currentControlScope } from '../session/control-context'

const {
  handlers,
  openMock,
  toolInterceptSubmitMock,
  toolInterceptCancelMock,
  acquireSessionControlMock,
  getGatewayMock,
} = vi.hoisted(() => ({
  handlers: new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>(),
  openMock: vi.fn(async () => ({
    entry: {
      id: 'diff-app',
      distDir: '/tmp/diff',
      installDir: '/tmp/diff',
      isDev: true,
      manifest: { appId: 'diff-app', name: 'Diff', main: 'node.js', apiVersion: 2 },
    },
    host: { ready: true },
  })),
  toolInterceptSubmitMock: vi.fn(async () => {}),
  toolInterceptCancelMock: vi.fn(async () => {}),
  acquireSessionControlMock: vi.fn(async () => ({ leaseId: 'lease-1', generation: '3' })),
  getGatewayMock: vi.fn(),
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (event: { sender: { id: number } }, ...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    }),
  },
}))

vi.mock('../environment', () => ({
  getEnvironmentHost: () => ({
    getGateway: getGatewayMock,
    acquireSessionControl: acquireSessionControlMock,
  }),
}))

vi.mock('../environment/host-action-executor', () => ({
  setRemoteMiniAppUiHandler: vi.fn(),
}))

vi.mock('./desktop-miniapp-runtime', () => ({
  rememberMiniAppBasePath: vi.fn(),
  setAllowedMedia: vi.fn(),
}))

vi.mock('./desktop-miniapp-legacy-ipc', () => ({
  registerLegacyMiniAppIpc: vi.fn(),
}))

vi.mock('./miniapp-file-transfer', () => ({
  downloadMiniAppAllowedFile: vi.fn(),
  registerMiniAppDragDownloadUrl: vi.fn(),
}))

vi.mock('./miniapp-origin-registry', () => ({
  clearMiniAppOriginsForEnvironment: vi.fn(),
  registerMiniAppOrigin: vi.fn(() => ({
    originHost: 'diff-app.0123456789abcdef',
    partition: 'persist:miniapp-diff-app-0123456789ab',
  })),
}))

vi.mock('./miniapp-asset-cache', () => ({
  sharedMiniAppAssetCache: { deletePrefix: vi.fn() },
}))

import { registerDesktopMiniAppIpc } from './desktop-miniapp-ipc'

describe('desktop miniapp IPC session leases', () => {
  const gateway = {
    open: openMock,
    toolInterceptSubmit: toolInterceptSubmitMock,
    toolInterceptCancel: toolInterceptCancelMock,
    onHostsChanged: vi.fn(() => () => {}),
    onHostLog: vi.fn(() => () => {}),
    subscribeEvents: vi.fn(() => () => {}),
  }

  beforeEach(() => {
    handlers.clear()
    openMock.mockClear()
    toolInterceptSubmitMock.mockClear()
    toolInterceptCancelMock.mockClear()
    acquireSessionControlMock.mockClear()
    getGatewayMock.mockReset()
    getGatewayMock.mockReturnValue({ miniapps: gateway })
    registerDesktopMiniAppIpc({
      getAllWindows: () => [],
      getMainWindow: () => null,
      getLocalEnvironmentId: () => 'local-env',
      submitLocalToolIntercept: vi.fn(),
      cancelLocalToolIntercept: vi.fn(),
    } as Parameters<typeof registerDesktopMiniAppIpc>[0])
  })

  it('acquires a local window lease for miniapp:env-open with sessionId', async () => {
    let seenClientId: string | undefined
    acquireSessionControlMock.mockImplementationOnce(async () => {
      seenClientId = currentControlScope()?.clientSessionId
      return { leaseId: 'lease-1', generation: '3' }
    })

    const handler = handlers.get('miniapp:env-open')
    await handler!({ sender: { id: 7 } }, {
      projectId: 'proj-1',
      appId: 'diff-app',
      clientId: 'c1',
      sessionId: 'sess-1',
    })

    expect(seenClientId).toBe('ipc:7')
    expect(acquireSessionControlMock).toHaveBeenCalledWith('local', 'sess-1')
    expect(openMock).toHaveBeenCalledWith({
      projectId: 'proj-1',
      appId: 'diff-app',
      clientId: 'c1',
      sessionId: 'sess-1',
      surface: 'desktop',
      leaseId: 'lease-1',
      generation: '3',
    })
  })

  it('acquires a remote lease for miniapp:env-open on a remote environment', async () => {
    const handler = handlers.get('miniapp:env-open')
    await handler!({ sender: { id: 9 } }, {
      environmentId: 'node-2',
      projectId: 'proj-2',
      appId: 'diff-app',
      clientId: 'c2',
      sessionId: 'sess-2',
    })

    expect(acquireSessionControlMock).toHaveBeenCalledWith('node-2', 'sess-2')
    expect(openMock).toHaveBeenCalledWith({
      projectId: 'proj-2',
      appId: 'diff-app',
      clientId: 'c2',
      sessionId: 'sess-2',
      surface: 'desktop',
      leaseId: 'lease-1',
      generation: '3',
    })
  })

  it('omits lease when miniapp:env-open has no sessionId', async () => {
    const handler = handlers.get('miniapp:env-open')
    await handler!({ sender: { id: 7 } }, {
      projectId: 'proj-1',
      appId: 'diff-app',
      clientId: 'c1',
    })

    expect(acquireSessionControlMock).not.toHaveBeenCalled()
    expect(openMock).toHaveBeenCalledWith({
      projectId: 'proj-1',
      appId: 'diff-app',
      clientId: 'c1',
      sessionId: undefined,
      surface: 'desktop',
    })
  })

  it('opens without sessionId or lease when a draft session is not found on the host', async () => {
    acquireSessionControlMock.mockRejectedValueOnce(Object.assign(new Error('Session not found: draft-1'), { code: 'not_found' }))
    const handler = handlers.get('miniapp:env-open')

    await handler!({ sender: { id: 7 } }, {
      projectId: 'proj-1',
      appId: 'diff-app',
      clientId: 'c1',
      sessionId: 'draft-1',
    })

    expect(acquireSessionControlMock).toHaveBeenCalledWith('local', 'draft-1')
    expect(openMock).toHaveBeenCalledWith({
      projectId: 'proj-1',
      appId: 'diff-app',
      clientId: 'c1',
      sessionId: undefined,
      surface: 'desktop',
    })
  })

  it('rethrows non-not_found lease errors from miniapp:env-open', async () => {
    acquireSessionControlMock.mockRejectedValueOnce(Object.assign(new Error('held by phone'), { code: 'failed_precondition' }))
    const handler = handlers.get('miniapp:env-open')

    await expect(handler!({ sender: { id: 7 } }, {
      projectId: 'proj-1',
      appId: 'diff-app',
      clientId: 'c1',
      sessionId: 'sess-1',
    })).rejects.toMatchObject({ code: 'failed_precondition' })

    expect(openMock).not.toHaveBeenCalled()
  })

  it('acquires and forwards a lease for remote intercept submit and cancel', async () => {
    const submitHandler = handlers.get('miniapp:env-intercept-submit')
    const cancelHandler = handlers.get('miniapp:env-intercept-cancel')

    await submitHandler!({ sender: { id: 7 } }, {
      environmentId: 'node-2',
      sessionId: 'sess-2',
      callId: 'call-1',
      userInput: { ok: true },
    })
    await cancelHandler!({ sender: { id: 7 } }, {
      environmentId: 'node-2',
      sessionId: 'sess-2',
      callId: 'call-1',
      reason: 'user',
    })

    expect(acquireSessionControlMock).toHaveBeenNthCalledWith(1, 'node-2', 'sess-2')
    expect(acquireSessionControlMock).toHaveBeenNthCalledWith(2, 'node-2', 'sess-2')
    expect(toolInterceptSubmitMock).toHaveBeenCalledWith({
      sessionId: 'sess-2',
      callId: 'call-1',
      userInput: { ok: true },
      leaseId: 'lease-1',
      generation: '3',
    })
    expect(toolInterceptCancelMock).toHaveBeenCalledWith({
      sessionId: 'sess-2',
      callId: 'call-1',
      reason: 'user',
      leaseId: 'lease-1',
      generation: '3',
    })
  })
})
