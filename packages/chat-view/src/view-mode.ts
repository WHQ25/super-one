/**
 * Which root the one chat-view document mounts. The phone ships a single bundle
 * (`CHAT_VIEW_HTML`), so a Markdown or text file preview reuses the transcript's
 * renderer instead of embedding a second copy of mermaid, KaTeX and Shiki.
 * The host picks the mode before the bundle runs.
 */
export type ChatViewMode = 'chat' | 'markdown-document' | 'code-document'

const MODES: readonly ChatViewMode[] = ['chat', 'markdown-document', 'code-document']

const MODE_GLOBAL = '__superoneChatViewMode'

/** A boot script for `injectedJavaScriptBeforeContentLoaded`. */
export function chatViewModeScript(mode: ChatViewMode): string {
  return `globalThis.${MODE_GLOBAL}=${JSON.stringify(mode)};`
}

export function currentChatViewMode(): ChatViewMode {
  const mode = (globalThis as Record<string, unknown>)[MODE_GLOBAL]
  return MODES.includes(mode as ChatViewMode) ? mode as ChatViewMode : 'chat'
}
