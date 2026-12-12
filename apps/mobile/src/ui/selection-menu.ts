import type { RefObject } from 'react'
import type { WebView } from 'react-native-webview'
import type { HostInbound, SelectionAction } from '@superone/chat-view'
import { useMobileLocale } from '../i18n/context'
import { injectHostMessage } from '../native-actions'

const ITEMS: { key: SelectionAction; label: string }[] = [
  { key: 'copy', label: 'Copy' },
  { key: 'addToChat', label: 'Add to Chat' },
  { key: 'addComment', label: 'Add Comment' },
]

/**
 * The desktop's selection menu on a chat-view WebView. Custom menu items
 * replace the system menu on both platforms, so Android's text-processing
 * entries from other apps (translate, search, …) no longer appear. The
 * document runs the item on the selection it remembered.
 */
export function useSelectionMenu(webRef: RefObject<WebView | null>) {
  const { t } = useMobileLocale()
  return {
    menuItems: ITEMS.map(({ key, label }) => ({ key, label: t(label) })),
    onCustomMenuSelection: (event: { nativeEvent: { key: string } }) => {
      const action = ITEMS.find((item) => item.key === event.nativeEvent.key)?.key
      if (action) injectHostMessage(webRef, { type: 'selectionAction', action } satisfies HostInbound)
    },
  }
}
