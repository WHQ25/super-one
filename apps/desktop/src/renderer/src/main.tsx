import log from 'electron-log/renderer'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { RootApp } from './components/shell/RootApp'
import { ErrorBoundary } from './components/shell/ErrorBoundary'
import { MiniWindowApp } from './components/shell/MiniWindowApp'
import { DragPreviewApp } from './components/shell/DragPreviewApp'
import { ComputerUsePermissionFloat } from './components/shell/ComputerUsePermissionFloat'
import { initI18n } from './i18n'
import './styles/index.css'
import './lib/scroll-overlay'
import './lib/selection/selection-fill'
import './lib/selection/selection-copy'
import { markStartup } from '@superone/shared/startup-marks'
import { startRendererStallMonitor } from './lib/stall-monitor'

markStartup('renderer-evaluated')
startRendererStallMonitor()

const params = new URLSearchParams(window.location.search)
const mode = params.get('mode')
const isMiniWindow = mode === 'miniwindow'
const isDragPreview = mode === 'dragpreview'
const isComputerUsePermissions = mode === 'computer-use-permissions'
const miniProject = params.get('project')
const miniSession = params.get('session')
const miniTitle = params.get('title')

if (isDragPreview || isComputerUsePermissions) {
  // Beat global body { background-color: var(--background) } so the panel
  // window does not paint a full-window card behind the float content.
  for (const el of [document.documentElement, document.body]) {
    el.style.setProperty('background', 'transparent', 'important')
    el.style.setProperty('background-color', 'transparent', 'important')
  }
  document.documentElement.classList.add('cu-transparent-shell')
}

window.addEventListener('error', (event) => {
  log.error('[renderer] window.error', event.message, event.filename, event.lineno, event.error?.stack)
})
window.addEventListener('unhandledrejection', (event) => {
  log.error('[renderer] unhandledrejection', event.reason)
})

const I18N_BOOT_TIMEOUT_MS = 3_000

void Promise.race([
  initI18n(),
  new Promise<void>((resolve) => {
    setTimeout(resolve, I18N_BOOT_TIMEOUT_MS)
  }),
]).finally(() => {
  markStartup('react-render')
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        {isDragPreview
          ? <DragPreviewApp />
          : isComputerUsePermissions
            ? <ComputerUsePermissionFloat />
            : isMiniWindow && miniProject && miniSession
              ? (
                <>
                  <MiniWindowApp projectPath={miniProject} sessionId={miniSession} initialTitle={miniTitle ?? undefined} />
                  <Toaster position="bottom-center" />
                </>
              )
              : (
                <>
                  <RootApp />
                  <Toaster position="bottom-center" />
                </>
              )}
      </ErrorBoundary>
    </StrictMode>
  )
})
