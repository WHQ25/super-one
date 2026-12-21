import type { NativeWindowLayoutState, SessionLayoutSnapshot, SessionSplitLayout } from './layout-session-api'
import type { SuperOneComposerOpenOptions, SuperOneComposerOutcome, SuperOneComposerSpec } from './composer-api'
export type { SuperOneComposerOpenOptions, SuperOneComposerOutcome, SuperOneComposerSpec } from './composer-api'

export interface SuperOneThemeVars {
  [key: string]: string
}

export type SuperOneLocale = 'en' | 'zh'

export interface SuperOnePlatform {
  readonly os: string
  readonly arch: string
}

export interface SuperOneEnvironment {
  readonly environmentId: string
  readonly isLocal: boolean
  readonly platform: SuperOnePlatform
}

export interface SuperOneCapabilities {
  readonly isLocal: boolean
  readonly surface: 'desktop' | 'mobile'
  readonly desktopOverlays: boolean
  readonly popovers: boolean
  readonly layout: boolean
  readonly clipboard: boolean
  readonly startDrag: boolean
  readonly revealInFolder: boolean
  readonly downloadFile: boolean
}

export type SuperOneBackendConnectionState = 'connected' | 'reconnecting' | 'stopped'

export interface SuperOneBackendCallOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export interface SuperOneBackendBridge {
  call<TResult = unknown>(
    method: string,
    params?: unknown,
    options?: SuperOneBackendCallOptions,
  ): Promise<TResult>
  on<TPayload = unknown>(event: string, handler: (payload: TPayload) => void): () => void
  onStateChange(handler: (state: SuperOneBackendConnectionState) => void): () => void
}

export type SuperOneToastType = 'success' | 'error' | 'info' | 'warning'

export interface SuperOneClipboard {
  read(): Promise<string>
  write(text: string): Promise<void>
}

export interface SuperOneHostApi {
  toast(message: string, type?: SuperOneToastType): Promise<void>
  openExternal(url: string): Promise<void>
  readonly clipboard: SuperOneClipboard
  revealInFolder(path: string): Promise<void>
  downloadFile(path: string): Promise<void>
}

export interface SuperOneAgentContextOptions {
  summary: string
  content: string
  mode?: 'inject' | 'suggest'
  color?: string
}

export interface SuperOneAgentApi {
  sendPrompt(text: string): Promise<void>
  setContext(opts: SuperOneAgentContextOptions): Promise<void>
  clearContext(): Promise<void>
  onContextConsumed(handler: () => void): () => void
}

export type SuperOneLayoutChatPosition =
  | 'top-left' | 'top' | 'top-right' | 'right' | 'bottom-right' | 'bottom' | 'bottom-left' | 'left'

export type SuperOneLayoutAction =
  | 'open_file'
  | 'focus_tab' | 'close_tab' | 'move_tab' | 'resize_group'
  | 'show_panel' | 'hide_panel' | 'maximize_panel' | 'restore_panel' | 'panel_side'
  | 'show_sidebar' | 'hide_sidebar' | 'resize_sidebar' | 'resize_panel' | 'chat_mode' | 'window_mode'
  | 'resize_window' | 'enter_fullscreen' | 'exit_fullscreen'
  | 'show_terminal' | 'hide_terminal'
  | 'split_session' | 'close_split' | 'maximize_split' | 'restore_splits' | 'resize_splits'

export interface SuperOneLayoutRequest {
  action: SuperOneLayoutAction
  path?: string
  line?: number
  tab?: string
  group?: number
  direction?: 'right' | 'down' | 'left' | 'up' | 'into'
  index?: number
  side?: 'left' | 'right'
  sessionId?: string
  sessionIds?: (string | { environmentId: string; sessionId: string })[]
  layout?: SessionSplitLayout
  closeAll?: boolean
  dividers?: { id: string; ratio: number }[]
  width?: number
  height?: number
  mode?: 'docked' | 'floating' | 'icon' | 'mini' | 'full'
  position?: SuperOneLayoutChatPosition
}

export interface SuperOneLayoutTab {
  tab: string
  kind: 'file' | 'browser' | 'terminal' | 'miniapp' | 'device' | 'side-chat' | 'trajectory' | 'tool-preview' | 'mcp-app' | 'mod-pane' | 'plugin-panel' | 'review' | 'other'
  title: string
  active: boolean
  group: number
  openedBy: 'agent' | 'miniapp' | 'user'
}

export interface SuperOneLayoutSnapshot {
  layout?: SessionLayoutSnapshot
  targetSession?: { environmentId: string; sessionId: string }
  focusedSession?: { environmentId: string; sessionId: string } | null
  visibleSessions?: Array<{ environmentId: string; sessionId: string }>
  visible: boolean
  window: { visible: boolean; mode: 'mini' | 'full'; transitioning: boolean; native?: NativeWindowLayoutState; sidebar: 'expanded' | 'collapsed'; layout: 'single' | 'split'; splitSessions?: string[] }
  panel: { open: boolean; onScreen: boolean; side: 'left' | 'right'; maximized: boolean }
  terminal: { open: boolean }
  chatMode: 'docked' | 'floating' | 'icon'
  chatPosition: SuperOneLayoutChatPosition
  sizes: {
    window: number
    sidebar: { width: number; min: number; max: number }
    panel: { width: number; min: number; max: number }
    chat: { width: number; min: number }
  }
  groups: Array<{ group: number; x: number; y: number; width: number; height: number }>
  tabs: SuperOneLayoutTab[]
  self?: string
}

export interface SuperOneLayoutResult {
  layout?: SessionLayoutSnapshot
  state?: Partial<Pick<SuperOneLayoutSnapshot, 'window' | 'panel' | 'terminal' | 'chatMode' | 'chatPosition' | 'sizes' | 'tabs' | 'groups'>>
  status: 'applied' | 'queued' | 'skipped'
  visible: boolean
  tab?: string
  reason?: 'not_visible' | 'superseded'
  targetSession?: { environmentId: string; sessionId: string }
  width?: number
  height?: number
}

export interface SuperOneLayoutApi {
  snapshot(): Promise<SuperOneLayoutSnapshot>
  act(request: SuperOneLayoutRequest): Promise<SuperOneLayoutResult>
}

export interface SuperOneContextMenuItem {
  id: string
  label: string
  icon?: string
  disabled?: boolean
  variant?: 'default' | 'destructive'
  separator?: boolean
  group?: string
}

export interface SuperOnePopoverHandle {
  postMessage(data: unknown): void
  onMessage(callback: (data: unknown) => void): void
  close(): void
  onClose(callback: () => void): void
}

export interface SuperOnePopoverApi {
  readonly data: unknown
  postMessage(data: unknown): void
  onMessage(callback: (data: unknown) => void): void
  close(): void
}

export interface SuperOneToolInterceptApi {
  readonly phase: 'intercept'
  readonly callId: string
  readonly toolName: string
  readonly data: unknown
  submit(userInput: Record<string, unknown>): void
  cancel(reason?: string | null): void
}

export interface SuperOneToolResultApi {
  readonly phase: 'result'
  readonly callId: string
  readonly toolName: string
  readonly data: unknown
  close(): void
}

export interface SuperOneToolStandaloneApi {
  readonly phase: 'standalone'
  readonly callId: string
  readonly toolName: string
  getState(): { args: Record<string, unknown> | null; result: unknown; error: string | null }
  onDidChange(callback: (state: { args: Record<string, unknown> | null; result: unknown; error: string | null }) => void): () => void
}

export type SuperOneToolRendererApi = SuperOneToolInterceptApi | SuperOneToolResultApi | SuperOneToolStandaloneApi

export interface SuperOneComposerApi {
  open(spec: SuperOneComposerSpec, options?: SuperOneComposerOpenOptions): Promise<SuperOneComposerOutcome>
}

export interface SuperOne {
  readonly version: string
  readonly environment: SuperOneEnvironment
  readonly capabilities: SuperOneCapabilities
  readonly backend: SuperOneBackendBridge
  readonly composer: SuperOneComposerApi
  readonly agent: SuperOneAgentApi
  readonly host: SuperOneHostApi
  readonly layout: SuperOneLayoutApi
  locale: {
    get(): SuperOneLocale
    onChange(callback: (locale: SuperOneLocale) => void): () => void
  }
  theme: {
    getVars(): SuperOneThemeVars
    onChange(callback: (vars: SuperOneThemeVars) => void): () => void
  }
  ui: {
    showTooltip(anchorRect: { x: number; y: number; width: number; height: number }, text: string, side?: 'top' | 'bottom' | 'left' | 'right'): void
    hideTooltip(): void
    startDrag(paths: string | string[], opts?: { iconPng?: ArrayBuffer; scaleFactor?: number }): void
    showContextMenu(position: { x: number; y: number }, items: SuperOneContextMenuItem[]): Promise<string | null>
    showPopover(options: {
      template: string
      data?: unknown
      anchorRect: { x: number; y: number; width: number; height: number }
      side?: 'top' | 'bottom' | 'left' | 'right'
      align?: 'start' | 'center' | 'end'
      width?: number
      maxHeight?: number
    }): SuperOnePopoverHandle
  }
  popover?: SuperOnePopoverApi
  tool?: SuperOneToolRendererApi
  isDarkMode(): boolean
  onDarkModeChange(callback: (isDark: boolean) => void): () => void
}
