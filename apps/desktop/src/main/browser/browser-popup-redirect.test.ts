import { EventEmitter } from 'node:events'
import { app } from 'electron'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { AgentIpcChannels } from '@superone/shared/agent-types'
import { registerBrowserPopupRedirect } from './browser-popup-redirect'
import { ensureBrowserProfileSession } from './browser-profiles'

vi.mock('electron', () => ({
  app: new EventEmitter(),
  ipcMain: { handle: vi.fn() },
  session: { fromPartition: () => ({}) },
}))

const url = 'https://invalid.example/pixel.gif'
const error = 'net::ERR_CERT_COMMON_NAME_INVALID'

function failCertificate(isMainFrame: boolean) {
  const send = vi.fn()
  const contents = Object.assign(new EventEmitter(), {
    id: 42,
    getType: () => 'webview',
    session: ensureBrowserProfileSession(),
    hostWebContents: { send },
    setWindowOpenHandler: vi.fn(),
  })
  app.emit('web-contents-created', {}, contents)

  const preventDefault = vi.fn()
  const callback = vi.fn()
  contents.emit('certificate-error', { preventDefault }, url, error, {}, callback, isMainFrame)
  return { send, preventDefault, callback }
}

describe('browser certificate errors', () => {
  beforeAll(registerBrowserPopupRedirect)

  it('leaves an invalid subresource blocked without replacing the tab', () => {
    const { send, preventDefault, callback } = failCertificate(false)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(callback).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('warns the tab when the same URL fails as the main navigation', () => {
    const { send, preventDefault, callback } = failCertificate(true)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(callback).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith(AgentIpcChannels.BROWSER_CERT_ERROR, { webContentsId: 42, url, error })
  })
})
