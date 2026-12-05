import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, Menu, Tray, dialog, nativeImage } from 'electron'
import type { CloseAction, WindowClosePromptRequest, WindowClosePromptResponse } from '@superone/shared/agent-types'
import { t } from '../i18n'

export interface TrayIconPathInput {
  isPackaged: boolean
  resourcesPath: string
  appPath: string
  variantIcon: string
  customAppIconPath?: string | null
}

export function resolveTrayIconPath(input: TrayIconPathInput): string {
  if (input.customAppIconPath && existsSync(input.customAppIconPath)) {
    return input.customAppIconPath
  }
  if (input.isPackaged) {
    return join(input.resourcesPath, 'icon.png')
  }
  return join(input.appPath, input.variantIcon)
}

export interface TrayControllerDeps {
  platform: NodeJS.Platform
  isE2E: boolean
  productName: string
  getIconPath: () => string
  readCloseAction: () => CloseAction
  revealMainWindow: () => void
  isQuitting: () => boolean
  isInstallingUpdate: () => boolean
  hasRunningWork: () => boolean
  performQuit: () => void
  promptInRenderer?: (request: WindowClosePromptRequest) => Promise<WindowClosePromptResponse | null>
  onError?: (err: unknown) => void
}

export interface TrayController {
  init: () => void
  rebuildMenu: () => void
  destroy: () => void
  handleMainWindowClose: (event: Electron.Event, win: BrowserWindow) => void
  requestQuit: (options?: { parentWindow?: BrowserWindow | null; alwaysConfirm?: boolean }) => Promise<void>
}

export function createTrayController(deps: TrayControllerDeps): TrayController {
  let tray: Tray | null = null
  let dialogOpen = false
  let requestSeq = 0

  function nextRequestId(): string {
    requestSeq += 1
    return `close-prompt-${requestSeq}`
  }

  function rebuildMenu(): void {
    if (!tray) return
    const menu = Menu.buildFromTemplate([
      {
        label: t('settings.general.tray.open'),
        click: () => deps.revealMainWindow(),
      },
      { type: 'separator' },
      {
        label: t('settings.general.tray.quit'),
        click: () => {
          void requestQuit({ alwaysConfirm: true })
        },
      },
    ])
    tray.setContextMenu(menu)
  }

  function init(): void {
    if (deps.platform === 'darwin' || deps.isE2E || tray) return
    try {
      const iconPath = deps.getIconPath()
      const image = nativeImage.createFromPath(iconPath)
      if (image.isEmpty()) return
      tray = new Tray(image)
      tray.setToolTip(deps.productName)
      tray.on('click', () => deps.revealMainWindow())
      tray.on('double-click', () => deps.revealMainWindow())
      rebuildMenu()
    } catch (err) {
      deps.onError?.(err)
    }
  }

  function destroy(): void {
    if (!tray) return
    tray.destroy()
    tray = null
  }

  function resolveDialogParent(win?: BrowserWindow | null): BrowserWindow | undefined {
    if (!win || win.isDestroyed() || !win.isVisible()) return undefined
    return win
  }

  async function showMessageBox(
    parentWindow: BrowserWindow | null | undefined,
    options: Electron.MessageBoxOptions,
  ): Promise<Electron.MessageBoxReturnValue> {
    const parent = resolveDialogParent(parentWindow)
    return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
  }

  async function requestQuit(options?: { parentWindow?: BrowserWindow | null; alwaysConfirm?: boolean }): Promise<void> {
    if (deps.isQuitting()) return
    if (deps.isInstallingUpdate()) {
      deps.performQuit()
      return
    }
    const hasActiveWork = deps.hasRunningWork()
    if (!options?.alwaysConfirm && !hasActiveWork) {
      deps.performQuit()
      return
    }
    if (dialogOpen) return
    dialogOpen = true
    try {
      const request: WindowClosePromptRequest = {
        requestId: nextRequestId(),
        kind: 'quit-confirm',
        hasRunningWork: hasActiveWork,
      }
      const rendererResult = deps.promptInRenderer ? await deps.promptInRenderer(request) : null
      if (rendererResult) {
        if (rendererResult.action === 'quit') {
          deps.performQuit()
        }
        return
      }
      const { response } = await showMessageBox(options?.parentWindow, {
        type: 'question',
        buttons: [t('settings.general.tray.quitConfirmButton'), t('common.cancel')],
        defaultId: 0,
        cancelId: 1,
        message: t('settings.general.tray.quitConfirmTitle'),
        detail: hasActiveWork
          ? t('settings.general.tray.quitConfirmDetailRunning')
          : t('settings.general.tray.quitConfirmDetailIdle'),
      })
      if (response === 0) {
        deps.performQuit()
      }
    } finally {
      dialogOpen = false
    }
  }

  async function promptCloseAction(win: BrowserWindow): Promise<void> {
    if (dialogOpen) return
    dialogOpen = true
    let shouldConfirmQuit = false
    try {
      const request: WindowClosePromptRequest = {
        requestId: nextRequestId(),
        kind: 'close-action',
      }
      const rendererResult = deps.promptInRenderer ? await deps.promptInRenderer(request) : null
      let chosenAction: 'minimize-to-tray' | 'quit' | 'cancel' = 'cancel'
      if (rendererResult) {
        chosenAction = rendererResult.action
      } else {
        const { response } = await showMessageBox(win, {
          type: 'question',
          buttons: [
            t('settings.general.tray.minimizeToTray'),
            t('settings.general.tray.quitApp'),
            t('common.cancel'),
          ],
          defaultId: 0,
          cancelId: 2,
          message: t('settings.general.tray.closePromptTitle'),
          detail: t('settings.general.tray.closePromptDetail'),
        })
        chosenAction = response === 0 ? 'minimize-to-tray' : response === 1 ? 'quit' : 'cancel'
      }
      if (chosenAction === 'minimize-to-tray') {
        if (!win.isDestroyed()) {
          win.hide()
        }
      } else if (chosenAction === 'quit') {
        shouldConfirmQuit = true
      }
    } finally {
      dialogOpen = false
    }
    if (shouldConfirmQuit) {
      await requestQuit({ parentWindow: win, alwaysConfirm: true })
    }
  }

  function handleMainWindowClose(event: Electron.Event, win: BrowserWindow): void {
    if (deps.platform === 'darwin' || deps.isQuitting()) return
    event.preventDefault()
    const action = deps.readCloseAction()
    if (action === 'minimize-to-tray') {
      if (!win.isDestroyed()) {
        win.hide()
      }
      return
    }
    void promptCloseAction(win)
  }

  return {
    init,
    rebuildMenu,
    destroy,
    handleMainWindowClose,
    requestQuit,
  }
}
