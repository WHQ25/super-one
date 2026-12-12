import { createRoot } from 'react-dom/client'
import { ChatView, ChatViewErrorBoundary } from './ChatView'
import { initializeChatViewI18n } from './i18n'
import { MarkdownDocumentView } from './MarkdownDocumentView'
import { CodeDocumentView } from './CodeDocumentView'
import { currentChatViewMode } from './view-mode'
import './theme.css'

// Brand hue is present before the first React paint; setTheme can override it later.
document.documentElement.style.setProperty('--brand-hue', '250')
// The mobile host pre-paints its scheme (`chatViewPrePaintScript`) before this
// runs and leaves `color-scheme` inline as the marker; only fall back to dark
// when no host did (dev server, Storybook).
if (!document.documentElement.style.colorScheme) document.documentElement.classList.add('dark')

const ROOTS = { 'chat': ChatView, 'markdown-document': MarkdownDocumentView, 'code-document': CodeDocumentView }

async function start(): Promise<void> {
  await initializeChatViewI18n('en')
  const root = document.getElementById('root')
  if (!root) throw new Error('chat-view root element is missing')
  const Root = ROOTS[currentChatViewMode()]
  createRoot(root).render(
    <ChatViewErrorBoundary>
      <Root />
    </ChatViewErrorBoundary>,
  )
}

void start().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  document.body.innerHTML = '<pre class="chat-view-fatal"></pre>'
  const fatal = document.querySelector('.chat-view-fatal')
  if (fatal) fatal.textContent = message
  const bridge = globalThis as typeof globalThis & {
    ReactNativeWebView?: { postMessage(message: string): void }
  }
  bridge.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'error', fatal: true, message }))
})
