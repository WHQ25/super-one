import { describe, expect, it, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => {
  const trayInstance = {
    setToolTip: vi.fn(),
    setContextMenu: vi.fn(),
    on: vi.fn(),
    destroy: vi.fn(),
  }
  return {
    trayInstance,
    Tray: vi.fn(function () {
      return trayInstance
    }),
    buildFromTemplate: vi.fn((template) => template),
    showMessageBox: vi.fn(),
    createFromPath: vi.fn(() => ({ isEmpty: () => false })),
    existsSync: vi.fn(() => false),
  }
})

vi.mock('node:fs', () => ({
  existsSync: mocks.existsSync,
}))

vi.mock('electron', () => ({
  BrowserWindow: class {},
  Tray: mocks.Tray,
  Menu: {
    buildFromTemplate: mocks.buildFromTemplate,
  },
  dialog: {
    showMessageBox: mocks.showMessageBox,
  },
  nativeImage: {
    createFromPath: mocks.createFromPath,
  },
}))

vi.mock('../i18n', () => ({
  t: (key: string) => key,
}))

import { createTrayController, resolveTrayIconPath, type TrayControllerDeps } from './window-tray'

function makeWindow(visible = true) {
  return {
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => visible),
    hide: vi.fn(),
  } as unknown as Electron.BrowserWindow
}

function makeDeps(overrides: Partial<TrayControllerDeps> = {}): TrayControllerDeps {
  return {
    platform: 'win32',
    isE2E: false,
    productName: 'SuperOne',
    getIconPath: () => '/app/icon.png',
    readCloseAction: () => 'ask',
    revealMainWindow: vi.fn(),
    isQuitting: () => false,
    isInstallingUpdate: () => false,
    hasRunningWork: () => false,
    performQuit: vi.fn(),
    ...overrides,
  }
}

describe('resolveTrayIconPath', () => {
  beforeEach(() => {
    mocks.existsSync.mockReset()
  })

  it('prefers existing customAppIconPath', () => {
    mocks.existsSync.mockReturnValue(true)
    expect(resolveTrayIconPath({
      isPackaged: true,
      resourcesPath: '/res',
      appPath: '/app',
      variantIcon: 'build/icon.png',
      customAppIconPath: '/custom/icon.png',
    })).toBe('/custom/icon.png')
  })

  it('uses resourcesPath/icon.png when packaged', () => {
    expect(resolveTrayIconPath({
      isPackaged: true,
      resourcesPath: '/res',
      appPath: '/app',
      variantIcon: 'build/icon-alpha.png',
    })).toMatch(/[/\\]res[/\\]icon\.png$/)
  })

  it('uses appPath + variantIcon in development', () => {
    expect(resolveTrayIconPath({
      isPackaged: false,
      resourcesPath: '/res',
      appPath: '/app',
      variantIcon: 'build/icon-dev.png',
    })).toMatch(/[/\\]app[/\\]build[/\\]icon-dev\.png$/)
  })
})

describe('createTrayController', () => {
  beforeEach(() => {
    mocks.Tray.mockClear()
    mocks.trayInstance.setToolTip.mockClear()
    mocks.trayInstance.setContextMenu.mockClear()
    mocks.trayInstance.on.mockClear()
    mocks.trayInstance.destroy.mockClear()
    mocks.buildFromTemplate.mockClear()
    mocks.showMessageBox.mockReset()
    mocks.createFromPath.mockImplementation(() => ({ isEmpty: () => false }))
  })

  it('does not create tray or intercept close on macOS', () => {
    const deps = makeDeps({ platform: 'darwin' })
    const controller = createTrayController(deps)
    controller.init()
    expect(mocks.Tray).not.toHaveBeenCalled()

    const event = { preventDefault: vi.fn() } as unknown as Electron.Event
    controller.handleMainWindowClose(event, makeWindow())
    expect(event.preventDefault).not.toHaveBeenCalled()
  })

  it('creates tray on Windows and reveals window on click', () => {
    const deps = makeDeps()
    const controller = createTrayController(deps)
    controller.init()

    expect(mocks.Tray).toHaveBeenCalledOnce()
    expect(mocks.trayInstance.setToolTip).toHaveBeenCalledWith('SuperOne')
    expect(mocks.trayInstance.setContextMenu).toHaveBeenCalledOnce()

    const clickHandler = mocks.trayInstance.on.mock.calls.find(([ev]) => ev === 'click')?.[1]
    clickHandler?.()
    expect(deps.revealMainWindow).toHaveBeenCalledOnce()

    controller.destroy()
    expect(mocks.trayInstance.destroy).toHaveBeenCalledOnce()
  })

  it('hides window when closeAction is minimize-to-tray', () => {
    const deps = makeDeps({ readCloseAction: () => 'minimize-to-tray' })
    const controller = createTrayController(deps)
    const win = makeWindow()
    const event = { preventDefault: vi.fn() } as unknown as Electron.Event

    controller.handleMainWindowClose(event, win)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(win.hide).toHaveBeenCalledOnce()
    expect(deps.performQuit).not.toHaveBeenCalled()
  })

  it('does not quit when quit confirmation is cancelled', async () => {
    mocks.showMessageBox.mockResolvedValueOnce({ response: 1, checkboxChecked: false })
    const deps = makeDeps()
    const controller = createTrayController(deps)

    await controller.requestQuit({ alwaysConfirm: true })
    expect(mocks.showMessageBox).toHaveBeenCalledOnce()
    expect(deps.performQuit).not.toHaveBeenCalled()
  })

  it('prompts on ask and hides window without saving setting', async () => {
    mocks.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    const deps = makeDeps({ readCloseAction: () => 'ask' })
    const controller = createTrayController(deps)
    const win = makeWindow()
    const event = { preventDefault: vi.fn() } as unknown as Electron.Event

    controller.handleMainWindowClose(event, win)
    await vi.waitFor(() => {
      expect(win.hide).toHaveBeenCalledOnce()
    })
    expect(deps.performQuit).not.toHaveBeenCalled()
  })

  it('prompts on ask and shows quit confirmation before quitting', async () => {
    mocks.showMessageBox
      .mockResolvedValueOnce({ response: 1, checkboxChecked: false })
      .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    const deps = makeDeps({ readCloseAction: () => 'ask', hasRunningWork: () => true })
    const controller = createTrayController(deps)
    const win = makeWindow()
    const event = { preventDefault: vi.fn() } as unknown as Electron.Event

    controller.handleMainWindowClose(event, win)
    await vi.waitFor(() => {
      expect(deps.performQuit).toHaveBeenCalledOnce()
    })
    expect(mocks.showMessageBox).toHaveBeenCalledTimes(2)
    expect(mocks.showMessageBox.mock.calls[1]?.[1]).toMatchObject({
      detail: 'settings.general.tray.quitConfirmDetailRunning',
    })
  })

  it('skips dialog when installing update', async () => {
    const deps = makeDeps({ isInstallingUpdate: () => true })
    const controller = createTrayController(deps)
    await controller.requestQuit({ alwaysConfirm: true })
    expect(mocks.showMessageBox).not.toHaveBeenCalled()
    expect(deps.performQuit).toHaveBeenCalledOnce()
  })

  it('uses promptInRenderer before falling back to native dialog', async () => {
    const promptInRenderer = vi
      .fn()
      .mockResolvedValueOnce({ requestId: '1', action: 'quit' })
      .mockResolvedValueOnce({ requestId: '2', action: 'quit' })
    const deps = makeDeps({ readCloseAction: () => 'ask', promptInRenderer })
    const controller = createTrayController(deps)
    const win = makeWindow()
    const event = { preventDefault: vi.fn() } as unknown as Electron.Event

    controller.handleMainWindowClose(event, win)
    await vi.waitFor(() => {
      expect(deps.performQuit).toHaveBeenCalledOnce()
    })
    expect(promptInRenderer).toHaveBeenCalledTimes(2)
    expect(mocks.showMessageBox).not.toHaveBeenCalled()
  })
})
