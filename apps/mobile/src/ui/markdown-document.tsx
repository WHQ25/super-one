import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import { WebView } from 'react-native-webview'
import { CHAT_VIEW_HTML, type HostInbound, type HostOutbound } from '@superone/chat-view'
import { chatViewModeScript, type ChatViewMode } from '@superone/chat-view/view-mode'
import { useMobileLocale } from '../i18n/context'
import { resolveMarkdownDocumentRequest, type MarkdownDocumentPorts } from '../markdown-document-requests'
import { injectHostMessage } from '../native-actions'
import { chatViewPrePaintScript, hostMessageIsReady } from '../screens/chat-webview-boot'
import { createChatWebViewChannel } from '../screens/chat-webview-channel'
import { parentRemotePath } from '../shell-state'
import { useMobileTheme } from '../theme/context'
import { mobileWebViewTheme } from '../theme/tokens'
import { useSelectionMenu } from './selection-menu'

const SOURCE = { html: CHAT_VIEW_HTML }

type DocumentPageProps = {
  /** Absent while the file is still on its way from the host. */
  text?: string
  path: string
  ports?: MarkdownDocumentPorts
  comments?: HostInbound
  placeholder: ReactNode
}

/**
 * A file page drawn by the chat WebView in one of its single-file modes, so it
 * reads as it does in the transcript and on the desktop, with the desktop's
 * selection menu. Mount it as soon as the file's kind is known, before the
 * text has arrived: the renderer then boots while the host is still reading
 * the file. `placeholder` covers it until the document's first frame.
 */
function DocumentWebView({ mode, testID, show, comments, directory, ports, placeholder }: {
  mode: Exclude<ChatViewMode, 'chat'>
  testID: string
  /** The message that hands the document its file; absent until the text arrives. */
  show?: HostInbound
  comments?: HostInbound
  /** Where the file's relative links and media resolve. */
  directory: string
  ports?: MarkdownDocumentPorts
  placeholder: ReactNode
}) {
  const { tokens } = useMobileTheme()
  const { locale } = useMobileLocale()
  const { fontScale } = useWindowDimensions()
  const web = useRef<WebView>(null)
  const [ready, setReady] = useState(false)
  const [rendered, setRendered] = useState(false)
  // Captured on mount: changing it remounts WKWebView onto its white default.
  const [boot] = useState(() => chatViewModeScript(mode) + chatViewPrePaintScript(tokens.colors.background, tokens.scheme))
  const [channel] = useState(createChatWebViewChannel)
  const selectionMenu = useSelectionMenu(web)

  useEffect(() => { if (ready) injectHostMessage(web, mobileWebViewTheme(tokens)) }, [ready, tokens])
  useEffect(() => { if (ready) injectHostMessage(web, { type: 'setViewport', fontScale, locale }) }, [ready, fontScale, locale])
  useEffect(() => { if (ready && show) injectHostMessage(web, show) }, [ready, show])
  useEffect(() => { if (ready && comments) injectHostMessage(web, comments) }, [ready, comments])

  return (
    <View style={styles.flex}>
      <WebView
        testID={testID}
        ref={web}
        originWhitelist={['*']}
        source={SOURCE}
        injectedJavaScriptBeforeContentLoaded={boot}
        style={[styles.flex, { backgroundColor: tokens.colors.background }]}
        containerStyle={{ backgroundColor: tokens.colors.background }}
        {...selectionMenu}
        onLoadStart={() => { channel.reset(); setReady(false); setRendered(false) }}
        onMessage={(event) => {
          const raw = channel.receive(event.nativeEvent.data, (message) => injectHostMessage(web, message))
          if (raw === null) return
          if (hostMessageIsReady(raw)) { setReady(true); return }
          const message = JSON.parse(raw) as HostOutbound
          if (message.type === 'documentRendered') { setRendered(true); return }
          if (message.type !== 'requestNative') return
          void resolveMarkdownDocumentRequest(message, ports, directory)
            .then((result) => injectHostMessage(web, result))
        }}
        onContentProcessDidTerminate={() => web.current?.reload()}
        onRenderProcessGone={() => web.current?.reload()}
      />
      {rendered ? null : <View style={[StyleSheet.absoluteFill, { backgroundColor: tokens.colors.background }]}>{placeholder}</View>}
    </View>
  )
}

/**
 * A Markdown file rendered by the chat WebView's own pipeline in its
 * `markdown-document` mode: mermaid, math, highlighted code, tables and host images.
 */
export function MarkdownDocumentView({ text, path, ports, comments, placeholder }: DocumentPageProps) {
  const directory = parentRemotePath(path)
  const show = useMemo<HostInbound | undefined>(
    () => text === undefined ? undefined : { type: 'showMarkdownDocument', text, directory, path },
    [text, directory, path],
  )
  return <DocumentWebView mode="markdown-document" testID="markdown-document" show={show} comments={comments} directory={directory} ports={ports} placeholder={placeholder} />
}

/** A text file listed with line numbers (`code-document` mode), scrolled to `line`. */
export function CodeDocumentView({ text, path, line, ports, comments, placeholder }: DocumentPageProps & { line?: number }) {
  const directory = parentRemotePath(path)
  const show = useMemo<HostInbound | undefined>(
    () => text === undefined ? undefined : { type: 'showCodeDocument', text, path, ...(line ? { line } : {}) },
    [text, path, line],
  )
  return <DocumentWebView mode="code-document" testID="code-document" show={show} comments={comments} directory={directory} ports={ports} placeholder={placeholder} />
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
})
