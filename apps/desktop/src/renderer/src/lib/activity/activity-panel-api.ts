import type { DockviewApi, AddPanelPositionOptions, DockviewGroupPanel, IDockviewPanel, IDockviewGroupPanel, SerializedDockview } from 'dockview-core'
import { useActivityPanelStore } from '@/stores/activity-panel'
import { useBrowserStore } from '@/stores/browser'
import { useBrowserProfilesStore } from '@/stores/browser-profiles'
import { useDeviceInstanceStore } from '@/stores/device-instances'
import { toolUiPreviewSlotKey } from '@/stores/miniapp-tool-preview'
import { isBlankUrl, normalizeUrl } from '@/lib/browser/browser-url'
import { defaultLoopbackTarget } from '@/lib/browser/browser-loopback-target'
import { isLoopbackUrl } from '@superone/shared/environment/loopback-tunnel'
import { getCachedEnvironmentItems, loadEnvironmentItems } from '@/lib/environment-list'
import { normalizeFileLinkTarget } from '@/lib/file-link'
import { LAYOUT } from '@/lib/layout-constants'
import { disposeActivityTermInstance } from '@/lib/activity/activity-term-instances'
import { closeMcpAppTabs } from './mcp-app-tabs'
import { recordDockOpener } from './dock-ownership'
import { useMcpAppLayout } from '@/stores/mcp-app-layout'
import { parseRemoteSessionKey, parseRemoteTerminalKey } from '@superone/shared/remote-resource-key'
import { useTerminalStore } from '@/stores/terminal'
import { bumpActivityDockRevision } from './activity-dock-revision'
import { terminalLayoutOwner } from './session-terminals'

let dockApi: DockviewApi | null = null
let pendingAction: (() => void) | null = null
let onDockReadyCb: (() => void) | null = null
let currentSessionIdGetter: (() => string | null) | null = null

// Panels opened while mosaic (chat-only) owns the layout live in the hidden dock,
// but exiting mosaic restores each tile's parked snapshot and clobbers them. While
// recording is on (App toggles it on mosaic entry) we remember the opens and replay
// them after the exit-restore so they survive the return to single and show. A
// getter-injection-free boolean keeps this module clear of store import cycles.
/**
 * Panel id of the single side-chat tab. Declared here rather than in the store so
 * the dock API stays free of a store import (`stores/side-chat` reads the chat
 * store, which reaches back into this module).
 */
export const SIDE_CHAT_PANEL_ID = 'side-chat'

/**
 * Activity-panel width from before a side chat shrank it, or null when the side
 * chat is not the reason the panel is at its current width.
 *
 * A side chat is a narrow companion column, not a workspace: opening one pins the
 * panel to its floor so the main thread keeps the room. Closing it hands the width
 * back — unless the user has since dragged the sash, which is why the restore
 * checks that the width is still the one we set rather than trusting the memo.
 */
let widthBeforeSideChat: number | null = null

function shrinkPanelForSideChat() {
  const store = useActivityPanelStore.getState()
  if (store.panelWidth <= LAYOUT.MIN_AP) return
  // Only remember the width the FIRST time, so reopening a side chat over an
  // already-shrunk panel cannot overwrite the user's real width with 400.
  if (widthBeforeSideChat === null) widthBeforeSideChat = store.panelWidth
  store.setPanelWidth(LAYOUT.MIN_AP)
}

/** Hand the width back once a side chat's tab is really gone (not merely parked). */
export function restorePanelWidthAfterSideChat(): void {
  const width = widthBeforeSideChat
  widthBeforeSideChat = null
  if (width === null) return
  const store = useActivityPanelStore.getState()
  // The user widened the panel while the side chat was open — that is a newer
  // decision than ours, so leave it alone.
  if (store.panelWidth !== LAYOUT.MIN_AP) return
  store.setPanelWidth(width)
}

let mosaicOpenedPanels: { id: string; replay: () => void }[] = []
let mosaicRecording = false

export function beginMosaicRecording() {
  mosaicRecording = true
  mosaicOpenedPanels = []
}

function recordMosaicOpen(id: string, replay: () => void) {
  if (!mosaicRecording) return
  if (mosaicOpenedPanels.some((p) => p.id === id)) return
  mosaicOpenedPanels.push({ id, replay })
}

function removeMosaicOpen(id: string) {
  if (!mosaicOpenedPanels.length) return
  mosaicOpenedPanels = mosaicOpenedPanels.filter((p) => p.id !== id)
}

export function replayMosaicOpenedPanels() {
  mosaicRecording = false
  const panels = mosaicOpenedPanels
  mosaicOpenedPanels = []
  for (const p of panels) p.replay()
}

export function setCurrentSessionIdGetter(getter: (() => string | null) | null) {
  currentSessionIdGetter = getter
}

/** The session whose layout the dock shows; null before any session claimed it. */
export function dockSessionId(): string | null {
  return currentSessionIdGetter?.() ?? null
}

export function setDockApi(api: DockviewApi | null) {
  if (api && dockApi === api) return
  dockApi = api
  if (!api) useActivityPanelStore.getState().setMaximizedGroup(null)
  if (api) onDockReadyCb?.()
  if (api && pendingAction) {
    const action = pendingAction
    pendingAction = null
    action()
  }
}

export function getDockApi() {
  return dockApi
}

export function setOnDockReady(cb: (() => void) | null) {
  onDockReadyCb = cb
}

export function getDockSnapshot(): SerializedDockview | null {
  closeMcpAppTabs()
  return dockApi?.toJSON() ?? null
}

let swappingLayout = false

/**
 * True while a whole dock layout is being swapped in or out.
 *
 * The dock is parked and restored per session, so switching sessions removes
 * every panel and re-adds it from JSON. Panel-removal listeners that mean
 * "the user closed this" — the side chat closes its session that way — have to
 * sit this out, or a session switch would destroy what it is only stashing.
 */
export function isLayoutSwapping(): boolean {
  return swappingLayout
}

export function applyDockSnapshot(json: SerializedDockview | null): boolean {
  if (!dockApi) return false
  useActivityPanelStore.getState().setMaximizedGroup(null)
  swappingLayout = true
  try {
    if (json) dockApi.fromJSON(json)
    else dockApi.clear()
  } finally {
    swappingLayout = false
  }
  bumpActivityDockRevision()
  return true
}

export function isDockReady(): boolean {
  return dockApi !== null
}

export const BOT_HOME_PANEL_PREFIX = 'bot-home:'
export const BOT_SETTINGS_PANEL_PREFIX = 'bot-settings:'
export const BOT_BEHAVIORS_PANEL_PREFIX = 'bot-behaviors:'
export const BOT_ACTIONS_PANEL_PREFIX = 'bot-actions:'
export const BOT_SESSION_PANEL_PREFIX = 'bot-session:'
export const ROOM_HOME_PANEL_PREFIX = 'room-home:'

export function botHomePanelId(botId: string): string {
  return `${BOT_HOME_PANEL_PREFIX}${botId}`
}

export function botSettingsPanelId(botId: string): string {
  return `${BOT_SETTINGS_PANEL_PREFIX}${botId}`
}

export function botBehaviorsPanelId(botId: string): string {
  return `${BOT_BEHAVIORS_PANEL_PREFIX}${botId}`
}

export function botActionsPanelId(botId: string): string {
  return `${BOT_ACTIONS_PANEL_PREFIX}${botId}`
}

export function botSessionPanelId(sessionId: string): string {
  return `${BOT_SESSION_PANEL_PREFIX}${sessionId}`
}

export function roomHomePanelId(roomId: string): string {
  return `${ROOM_HOME_PANEL_PREFIX}${roomId}`
}

/**
 * Layout key of a Bot Group. A group has no chat session of its own, so its
 * tabs are parked and restored under this key instead of the bot session that
 * was on screen before it.
 */
export function roomLayoutKey(roomId: string): string {
  return `room:${roomId}`
}

/**
 * Layout key of a bot whose Home Thread is not on screen. Its Bot Home must
 * not be parked into the session that was open before it.
 */
export function botPanelLayoutKey(botId: string): string {
  return `bot-panel:${botId}`
}

/** Drop a Bot Home tab that was opened into some other session's panel. */
export function closeForeignBotHomeTabs(ownerBotId: string | null, knownBotIds: ReadonlySet<string>): void {
  if (!dockApi || knownBotIds.size === 0) return
  for (const panel of [...dockApi.panels]) {
    if (!panel.id.startsWith(BOT_HOME_PANEL_PREFIX)) continue
    const botId = panel.id.slice(BOT_HOME_PANEL_PREFIX.length)
    if (!knownBotIds.has(botId) || botId === ownerBotId) continue
    panel.api.close()
  }
}

/** Close a group's Home tab restored into any layout but that group's own. */
export function closeGhostRoomHomePanels(layoutKey: string): void {
  if (!dockApi) return
  for (const panel of [...dockApi.panels]) {
    if (!panel.id.startsWith(ROOM_HOME_PANEL_PREFIX)) continue
    if (roomLayoutKey(panel.id.slice(ROOM_HOME_PANEL_PREFIX.length)) !== layoutKey) panel.api.close()
  }
}

/** Close every tab of a group's layout while it is on screen, so a deleted group leaves no browser or terminal behind. */
export function closeRoomLayoutPanels(roomId: string): void {
  if (!dockApi || dockSessionId() !== roomLayoutKey(roomId)) return
  for (const panel of [...dockApi.panels]) panel.api.close()
}

function openScopedDockTab(
  id: string,
  component: 'bot-home' | 'bot-settings' | 'bot-behaviors' | 'bot-actions' | 'room-home' | 'webhooks' | 'automations',
  tabComponent: 'bot-home-tab' | 'bot-settings-tab' | 'bot-behaviors-tab' | 'bot-actions-tab' | 'room-home-tab' | 'webhooks-tab' | 'automations-tab',
  params: Record<string, unknown>,
  title: string,
  opts?: { reveal?: boolean; activate?: boolean },
): void {
  if (opts?.reveal !== false) ensureVisible()
  recordMosaicOpen(id, () => openScopedDockTab(id, component, tabComponent, params, title, opts))
  execOrDefer(() => {
    if (!dockApi) return
    const existing = dockApi.panels.find((p) => p.id === id)
    if (existing) {
      if (existing.title !== title) existing.api.setTitle(title)
      if (Object.keys(params).length > 0) existing.api.updateParameters(params)
      if (opts?.activate !== false) activateInMaximizedGroup(existing)
      return
    }
    const position = positionInMaximizedGroup()
    dockApi.addPanel({
      id,
      component,
      tabComponent,
      title,
      params,
      ...(position ? { position } : {}),
    })
  })
}

export function openBotHomeTab(
  botId: string,
  title: string,
  opts?: { reveal?: boolean; activate?: boolean },
): void {
  openScopedDockTab(botHomePanelId(botId), 'bot-home', 'bot-home-tab', { botId }, title, opts)
}

export function closeBotHomeTab(botId: string): void {
  const id = botHomePanelId(botId)
  removeMosaicOpen(id)
  dockApi?.panels.find((p) => p.id === id)?.api.close()
}

export function openBotSettingsTab(
  botId: string,
  title: string,
  opts?: { reveal?: boolean; activate?: boolean },
): void {
  openScopedDockTab(botSettingsPanelId(botId), 'bot-settings', 'bot-settings-tab', { botId }, title, opts)
}

export function closeBotSettingsTab(botId: string): void {
  const id = botSettingsPanelId(botId)
  removeMosaicOpen(id)
  dockApi?.panels.find((p) => p.id === id)?.api.close()
}

export function openBotBehaviorsTab(
  botId: string,
  title: string,
  opts?: { reveal?: boolean; activate?: boolean },
): void {
  openScopedDockTab(botBehaviorsPanelId(botId), 'bot-behaviors', 'bot-behaviors-tab', { botId }, title, opts)
}

export function closeBotBehaviorsTab(botId: string): void {
  const id = botBehaviorsPanelId(botId)
  removeMosaicOpen(id)
  dockApi?.panels.find((p) => p.id === id)?.api.close()
}

export function openBotActionsTab(
  botId: string,
  title: string,
  opts?: { reveal?: boolean; activate?: boolean },
): void {
  openScopedDockTab(botActionsPanelId(botId), 'bot-actions', 'bot-actions-tab', { botId }, title, opts)
}

export function closeBotActionsTab(botId: string): void {
  const id = botActionsPanelId(botId)
  removeMosaicOpen(id)
  dockApi?.panels.find((p) => p.id === id)?.api.close()
}

export function openRoomHomeTab(
  roomId: string,
  title: string,
  opts?: { reveal?: boolean; activate?: boolean },
): void {
  openScopedDockTab(roomHomePanelId(roomId), 'room-home', 'room-home-tab', { roomId }, title, opts)
}

export function closeRoomHomeTab(roomId: string): void {
  const id = roomHomePanelId(roomId)
  removeMosaicOpen(id)
  dockApi?.panels.find((p) => p.id === id)?.api.close()
}

export const WEBHOOKS_PANEL_ID = 'system-app:webhooks'
export const AUTOMATIONS_PANEL_ID = 'system-app:automations'

export function openWebhooksTab(
  initialWebhookId?: string,
  opts?: { reveal?: boolean; activate?: boolean },
): void {
  openScopedDockTab(
    WEBHOOKS_PANEL_ID,
    'webhooks',
    'webhooks-tab',
    initialWebhookId ? { initialWebhookId } : {},
    'Webhooks',
    opts,
  )
}

export function openAutomationsTab(
  opts?: { reveal?: boolean; activate?: boolean },
): void {
  openScopedDockTab(
    AUTOMATIONS_PANEL_ID,
    'automations',
    'automations-tab',
    {},
    'Automations',
    opts,
  )
}

export function openBotSessionTab(
  projectPath: string,
  sessionId: string,
  title: string,
  opts?: { reveal?: boolean; activate?: boolean; preferVoiceView?: boolean; readOnly?: boolean },
): void {
  if (opts?.reveal !== false) ensureVisible()
  const id = botSessionPanelId(sessionId)
  recordMosaicOpen(id, () => openBotSessionTab(projectPath, sessionId, title, opts))
  execOrDefer(() => {
    if (!dockApi) return
    const extraParams = {
      ...(opts?.preferVoiceView ? { preferVoiceView: true } : {}),
      ...(opts?.readOnly ? { readOnly: true } : {}),
    }
    const existing = dockApi.panels.find((p) => p.id === id)
    if (existing) {
      if (existing.title !== title) existing.api.setTitle(title)
      if (opts?.preferVoiceView || opts?.readOnly) {
        existing.api.updateParameters?.({ projectPath, sessionId, ...extraParams })
      }
      if (opts?.activate !== false) activateInMaximizedGroup(existing)
      return
    }
    const position = positionInMaximizedGroup()
    dockApi.addPanel({
      id,
      component: 'bot-session',
      tabComponent: 'bot-session-tab',
      title,
      params: { projectPath, sessionId, ...extraParams },
      ...(position ? { position } : {}),
    })
  })
}

export const PLUGIN_PANEL_PREFIX = 'plugin:'

export function pluginPanelId(panelKey: string): string {
  return `${PLUGIN_PANEL_PREFIX}${panelKey}`
}

export function openPluginPanelTab(
  panelKey: string,
  title: string,
  params?: Record<string, unknown>,
  opts?: { reveal?: boolean; activate?: boolean },
): void {
  if (opts?.reveal !== false) ensureVisible()
  const id = pluginPanelId(panelKey)
  recordMosaicOpen(id, () => openPluginPanelTab(panelKey, title, params, opts))
  execOrDefer(() => {
    if (!dockApi) return
    const existing = dockApi.panels.find((p) => p.id === id)
    if (existing) {
      if (existing.title !== title) existing.api.setTitle(title)
      if (opts?.activate !== false) activateInMaximizedGroup(existing)
      return
    }
    const position = positionInMaximizedGroup()
    dockApi.addPanel({
      id,
      component: 'plugin-panel',
      tabComponent: 'plugin-panel-tab',
      title,
      params: { ...params, panelKey },
      ...(position ? { position } : {}),
    })
  })
}

export function closePluginPanelTab(panelKey: string): void {
  const id = pluginPanelId(panelKey)
  removeMosaicOpen(id)
  dockApi?.panels.find((p) => p.id === id)?.api.close()
}

export function closeGhostPluginPanels(isAlive: (panelKey: string) => boolean): void {
  if (!dockApi) return
  for (const panel of [...dockApi.panels]) {
    const contentComponent = (panel as { view?: { contentComponent?: string } }).view?.contentComponent
    const isPluginPanel = panel.id.startsWith(PLUGIN_PANEL_PREFIX) || contentComponent === 'plugin-panel'
    if (!isPluginPanel) continue
    const panelKey = (panel.params as { panelKey?: string } | undefined)?.panelKey
      ?? (panel.id.startsWith(PLUGIN_PANEL_PREFIX) ? panel.id.slice(PLUGIN_PANEL_PREFIX.length) : undefined)
    if (!panelKey || !isAlive(panelKey)) panel.api.close()
  }
}

export function closeGhostMiniAppPanels(isAlive: (instanceKey: string) => boolean): void {
  if (!dockApi) return
  for (const panel of [...dockApi.panels]) {
    if (!panel.id.startsWith('miniapp-')) continue
    const instanceKey = panel.id.slice('miniapp-'.length)
    if (!isAlive(instanceKey)) panel.api.close()
  }
}

/**
 * Drop a restored side-chat tab whose session is already gone.
 *
 * A side chat is serialized into its parent's parked layout like any other
 * panel, but the session behind it can be disposed while that layout is off
 * screen — opening a side chat from a different session discards the previous
 * one. Restoring the parent then re-adds a tab pointing at nothing.
 */
export function closeGhostSideChatPanel(isAlive: (sessionId: string) => boolean): void {
  if (!dockApi) return
  const panel = dockApi.panels.find((p) => p.id === SIDE_CHAT_PANEL_ID)
  if (!panel) return
  const sessionId = (panel.params as { sessionId?: string } | undefined)?.sessionId
  if (!sessionId || !isAlive(sessionId)) panel.api.close()
}

function ensureVisible() {
  const store = useActivityPanelStore.getState()
  if (!store.showPanel) store.setShowPanel(true, { forTab: true })
}

function execOrDefer(fn: () => void) {
  if (dockApi) {
    fn()
  } else {
    pendingAction = fn
  }
}

/**
 * Move DOM focus onto the active panel's content.
 *
 * Dockview activates a panel without touching focus — its `panel.focus()` only
 * flips the active flag — so a tab opened from the keyboard leaves focus wherever
 * it was, which after the first ⌘T is nowhere. Panel-scoped shortcuts are gated on
 * the activity panel owning focus (see activity-focus.ts), so the second ⌘T in a
 * row did nothing until the user clicked. The group's content container is
 * dockview's own focus target (tabIndex -1); whatever the panel renders can still
 * claim focus off it once mounted, as the terminal does.
 */
export function focusActivePanelContent(): void {
  const container = dockApi?.activeGroup?.element.querySelector<HTMLElement>('.dv-content-container')
  container?.focus({ preventScroll: true })
}

/**
 * Run a tab-opening action so it lands in `group` rather than wherever the
 * active tab happens to live.
 *
 * `addPanel` without an explicit `position` resolves against dockview's
 * `activeGroup` (`_doAddPanel`: `else referenceGroup = this.activeGroup`), and
 * dockview only activates a group from one of its tabs or its empty header
 * space — `TabsContainer` attaches no such handler to the three header-action
 * containers. So the "+" in a second group's header was opening its tab in the
 * first group, and a launcher on an empty group did the same.
 *
 * Activating first rather than threading a `referenceGroup` through every
 * `open*Tab` signature: clicking a group's "+" should focus that group anyway,
 * and it is the one form that also survives an opener with an await in it
 * (`openTerminalTab` spawns the pty before it adds its panel).
 *
 * `group` is undefined for the whole-dock watermark and for keyboard launches,
 * which correctly keep targeting the active group.
 */
export function launchInGroup(group: IDockviewGroupPanel | undefined, launch: () => void): void {
  if (group && !group.api.isActive) group.api.setActive()
  launch()
}

/**
 * Browser tabs the user just opened blank and in the foreground, waiting for their
 * omnibox to mount and claim focus — the Chrome behaviour where ⌘T lands the caret
 * in the address bar so a URL can be typed straight away.
 *
 * A handoff rather than a direct focus call because the panel's React content only
 * mounts after `addPanel` returns, so there is no input to focus yet. Blank tabs
 * only: opening a link in a new tab means the page is the thing you came for.
 */
const pendingOmniboxFocus = new Set<string>()

/** Consume the pending focus for this tab, if any. Single-shot. */
export function claimNewTabOmniboxFocus(browserId: string): boolean {
  return pendingOmniboxFocus.delete(browserId)
}

function getMaximizedGroup() {
  const groupId = useActivityPanelStore.getState().maximizedGroupId
  return groupId ? dockApi?.groups.find((group) => group.id === groupId) : undefined
}

function positionInMaximizedGroup(fallback?: AddPanelPositionOptions): AddPanelPositionOptions | undefined {
  const group = getMaximizedGroup()
  return group ? { referenceGroup: group, direction: 'within' } : fallback
}

function activateInMaximizedGroup(panel: IDockviewPanel, inactive = false) {
  const group = getMaximizedGroup()
  if (group && panel.group.id !== group.id) {
    panel.api.moveTo({ group, index: group.panels.length, skipSetActive: inactive })
  }
  if (!inactive) panel.api.setActive()
}

function addFilePanel(filePath: string, position?: AddPanelPositionOptions, fileRoot?: string) {
  if (!dockApi) return
  const normalizedPath = normalizeFileLinkTarget(filePath)
  const fileName = normalizedPath.split('/').pop() ?? normalizedPath
  dockApi.addPanel({
    id: `file:${normalizedPath}`,
    component: 'file-preview',
    tabComponent: 'file-preview-tab',
    title: fileName,
    params: { filePath: normalizedPath, ...(fileRoot ? { fileRoot } : {}) },
    ...(position ? { position } : {}),
  })
}

export function openFileTab(filePath: string) {
  ensureVisible()
  execOrDefer(() => {
    if (!dockApi) return
    const normalizedPath = normalizeFileLinkTarget(filePath)
    const panelId = `file:${normalizedPath}`
    const existing = dockApi.panels.find((p) => p.id === panelId)
    if (existing) {
      activateInMaximizedGroup(existing)
      return
    }
    const activePanel = dockApi.activePanel
    if (activePanel?.id.startsWith('file:')) {
      const group = activePanel.group
      addFilePanel(normalizedPath, positionInMaximizedGroup(group ? { referenceGroup: group, direction: 'within' } : undefined))
      activePanel.api.close()
      return
    }
    addFilePanel(normalizedPath, positionInMaximizedGroup())
  })
}

export function openNewFileTab(filePath: string, options?: { direction?: 'within' | 'right' | 'below' | 'above' | 'left'; referencePanel?: string; fileRoot?: string }) {
  ensureVisible()
  execOrDefer(() => {
    if (!dockApi) return
    const normalizedPath = normalizeFileLinkTarget(filePath)
    const panelId = `file:${normalizedPath}`
    const existing = dockApi.panels.find((p) => p.id === panelId)
    if (existing) {
      if (options?.fileRoot) existing.api.updateParameters?.({ fileRoot: options.fileRoot })
      activateInMaximizedGroup(existing)
      return
    }
    const position = options?.referencePanel
      ? { referencePanel: options.referencePanel, direction: options.direction ?? 'within' }
      : options?.direction && options.direction !== 'within'
        ? { direction: options.direction }
        : undefined
    addFilePanel(normalizedPath, positionInMaximizedGroup(position), options?.fileRoot)
  })
}

/**
 * `reveal: false` is the agent's path while the Activity panel is closed: the tab is
 * laid out in the hidden dock and presented in picture-in-picture instead.
 */
export function openMiniAppTab(instanceKey: string, appId: string, label: string, opts?: { reveal?: boolean }) {
  if (opts?.reveal !== false) ensureVisible()
  recordMosaicOpen(`miniapp-${instanceKey}`, () => openMiniAppTab(instanceKey, appId, label, opts))
  execOrDefer(() => {
    if (!dockApi) return
    const panelId = `miniapp-${instanceKey}`
    const existing = dockApi.panels.find((p) => p.id === panelId)
    if (existing) {
      activateInMaximizedGroup(existing)
      return
    }
    const position = positionInMaximizedGroup()
    dockApi.addPanel({
      id: panelId,
      component: 'miniapp',
      tabComponent: 'miniapp-tab',
      title: label,
      params: { instanceKey, appId },
      ...(position ? { position } : {}),
    })
  })
}

/** Open (or reveal) the fixture-driven tool UI preview of one development mini-app. */
export function openToolUiPreviewTab(previewKey: string, label: string, opts?: { reveal?: boolean }) {
  if (opts?.reveal !== false) ensureVisible()
  const panelId = toolUiPreviewSlotKey(previewKey)
  recordMosaicOpen(panelId, () => openToolUiPreviewTab(previewKey, label, opts))
  execOrDefer(() => {
    if (!dockApi) return
    const existing = dockApi.panels.find((p) => p.id === panelId)
    if (existing) {
      existing.api.setTitle(label)
      activateInMaximizedGroup(existing)
      return
    }
    const position = positionInMaximizedGroup()
    dockApi.addPanel({
      id: panelId,
      component: 'miniapp-tool-preview',
      tabComponent: 'miniapp-tool-preview-tab',
      title: label,
      params: { previewKey },
      ...(position ? { position } : {}),
    })
  })
}

export function closeToolUiPreviewTab(previewKey: string) {
  const panelId = toolUiPreviewSlotKey(previewKey)
  removeMosaicOpen(panelId)
  dockApi?.panels.find((p) => p.id === panelId)?.api.close()
}

/**
 * Open (or reveal) the Trajectory ledger for one dsh session.
 *
 * Keyed by session so a second open reveals the existing panel: the ledger is
 * a view of that session's log, and two of them would only compete to refresh.
 */
export function openTrajectoryTab(sessionId: string, label: string) {
  ensureVisible()
  const panelId = `trajectory-${sessionId}`
  recordMosaicOpen(panelId, () => openTrajectoryTab(sessionId, label))
  execOrDefer(() => {
    if (!dockApi) return
    const existing = dockApi.panels.find((p) => p.id === panelId)
    if (existing) {
      activateInMaximizedGroup(existing)
      return
    }
    const position = positionInMaximizedGroup()
    dockApi.addPanel({
      id: panelId,
      component: 'trajectory',
      tabComponent: 'trajectory-tab',
      title: label,
      params: { sessionId },
      ...(position ? { position } : {}),
    })
  })
}

export function closeTrajectoryTab(sessionId: string) {
  const panelId = `trajectory-${sessionId}`
  removeMosaicOpen(panelId)
  dockApi?.panels.find((p) => p.id === panelId)?.api.close()
}

export function openSwarmBoardTab(sessionId: string, label: string) {
  ensureVisible()
  const panelId = `swarm-board-${sessionId}`
  recordMosaicOpen(panelId, () => openSwarmBoardTab(sessionId, label))
  execOrDefer(() => {
    if (!dockApi) return
    const existing = dockApi.panels.find((p) => p.id === panelId)
    if (existing) {
      activateInMaximizedGroup(existing)
      return
    }
    const position = positionInMaximizedGroup()
    dockApi.addPanel({
      id: panelId,
      component: 'swarm-board',
      tabComponent: 'swarm-board-tab',
      title: label,
      params: { sessionId },
      ...(position ? { position } : {}),
    })
  })
}

export function closeSwarmBoardTab(sessionId: string) {
  const panelId = `swarm-board-${sessionId}`
  removeMosaicOpen(panelId)
  dockApi?.panels.find((p) => p.id === panelId)?.api.close()
}

export interface OpenReviewTabOptions {
  sessionId?: string
  projectPath?: string
  label?: string
  initialScope?: 'turn' | 'session' | 'workspace'
}

export function openReviewTab(options: OpenReviewTabOptions = {}) {
  ensureVisible()
  const key = options.sessionId || options.projectPath || 'workspace'
  const panelId = `review-${key}`
  recordMosaicOpen(panelId, () => openReviewTab(options))
  execOrDefer(() => {
    if (!dockApi) return
    const existing = dockApi.panels.find((p) => p.id === panelId)
    if (existing) {
      if (options.initialScope) {
        existing.api.updateParameters?.({
          sessionId: options.sessionId,
          projectPath: options.projectPath,
          initialScope: options.initialScope,
        })
      }
      activateInMaximizedGroup(existing)
      return
    }
    const position = positionInMaximizedGroup()
    dockApi.addPanel({
      id: panelId,
      component: 'review',
      tabComponent: 'review-tab',
      title: options.label || 'Review',
      params: {
        sessionId: options.sessionId,
        projectPath: options.projectPath,
        initialScope: options.initialScope ?? 'workspace',
      },
      ...(position ? { position } : {}),
    })
  })
}

export function closeReviewTab(panelId: string) {
  removeMosaicOpen(panelId)
  dockApi?.panels.find((p) => p.id === panelId)?.api.close()
}

/**
 * The single side-chat tab. Fixed panel id because only one side chat exists at
 * a time — reopening lands in the same slot in the strip rather than growing it.
 *
 * Not recorded via `recordMosaicOpen`: a side chat is scoped to the one session
 * it forked from, so re-materialising it into another tile's dock would show a
 * conversation branched off somebody else's thread.
 */
export function openSideChatTab(projectPath: string, sessionId: string, label: string) {
  ensureVisible()
  execOrDefer(() => {
    if (!dockApi) return
    const existing = dockApi.panels.find((p) => p.id === SIDE_CHAT_PANEL_ID)
    if (existing) {
      // Same session — the caller is surfacing the side chat already docked here
      // (e.g. a second "Ask in Side Chat"). Re-adding would remount the pane and
      // throw away its scroll position and in-flight composer text.
      if (existing.params?.sessionId === sessionId) {
        existing.api.setActive()
        return
      }
      // A different session means the previous side chat is already disposed, so
      // the slot is replaced rather than activated.
      existing.api.close()
    }
    shrinkPanelForSideChat()
    const position = positionInMaximizedGroup()
    dockApi.addPanel({
      id: SIDE_CHAT_PANEL_ID,
      component: 'side-chat',
      tabComponent: 'side-chat-tab',
      title: label,
      params: { projectPath, sessionId },
      ...(position ? { position } : {}),
    })
  })
}

const MOD_PANE_PREFIX = 'mod-pane:'
/** Dock tabs the roster sync closes itself; their removal is not the person's close. */
const syncClosingModPanes = new Set<string>()

export function modPanePanelId(sessionId: string, paneId: string): string {
  return `${MOD_PANE_PREFIX}${sessionId}:${paneId}`
}

export interface ModPaneTabParams {
  projectPath: string
  sessionId: string
  paneId: string
}

/** Pane ids of the mod tabs the dock holds for one session. */
export function listModPaneTabs(sessionId: string): string[] {
  const prefix = `${MOD_PANE_PREFIX}${sessionId}:`
  return (dockApi?.panels ?? []).filter((p) => p.id.startsWith(prefix)).map((p) => p.id.slice(prefix.length))
}

export function isModPaneTabOpen(sessionId: string, paneId: string): boolean {
  return !!dockApi?.panels.some((p) => p.id === modPanePanelId(sessionId, paneId))
}

/**
 * A Claude Code mod's pane as a dock tab. Idempotent: an open tab is retitled
 * and, when `activate`, brought to the front. `reveal` shows a hidden dock (a
 * pane opened with `focus`).
 */
export function openModPaneTab({ projectPath, sessionId, paneId, title, activate, reveal }: ModPaneTabParams & { title: string; activate?: boolean; reveal?: boolean }) {
  if (reveal) ensureVisible()
  execOrDefer(() => {
    if (!dockApi) return
    const id = modPanePanelId(sessionId, paneId)
    const existing = dockApi.panels.find((p) => p.id === id)
    if (existing) {
      if (existing.title !== title) existing.api.setTitle(title)
      if (activate && !existing.api.isActive) existing.api.setActive()
      return
    }
    const position = positionInMaximizedGroup()
    dockApi.addPanel({ id, component: 'mod-pane', tabComponent: 'mod-pane-tab', title, params: { projectPath, sessionId, paneId } satisfies ModPaneTabParams, ...(position ? { position } : {}) })
  })
}

export function closeModPaneTab(sessionId: string, paneId: string) {
  const id = modPanePanelId(sessionId, paneId)
  const panel = dockApi?.panels.find((p) => p.id === id)
  if (!panel) return
  syncClosingModPanes.add(id)
  try {
    panel.api.close()
  } finally {
    syncClosingModPanes.delete(id)
  }
}

export function isModPanePanel(panelId: string): boolean {
  return panelId.startsWith(MOD_PANE_PREFIX)
}

/** The person closed a mod's dock tab (not a layout swap, not the roster sync). */
export function isPersonClosingModPane(panelId: string): boolean {
  return isModPanePanel(panelId) && !isLayoutSwapping() && !syncClosingModPanes.has(panelId)
}

export function closeSideChatTab() {
  dockApi?.panels.find((p) => p.id === SIDE_CHAT_PANEL_ID)?.api.close()
}

/**
 * A place to watch a device from. Every call opens a NEW one unless handed an
 * instance that already exists.
 *
 * The instance, not the session, is the tab's identity — which is what lets one chat
 * session hold two devices at once (a client build and a merchant build, side by
 * side) and what lets a tab keep its place in the strip when the user picks a
 * different device inside it. Keyed by session, the second "+ → Device" only
 * re-activated the first tab, and there was no way to open a second device at all.
 */
export function openDeviceTab(sessionId: string, label: string, existingInstanceId?: string) {
  const instanceId = existingInstanceId
    ?? useDeviceInstanceStore.getState().open(sessionId)
  ensureVisible()
  const panelId = `device-${instanceId}`
  recordMosaicOpen(panelId, () => openDeviceTab(sessionId, label, instanceId))
  execOrDefer(() => {
    if (!dockApi) return
    const existing = dockApi.panels.find((panel) => panel.id === panelId)
    if (existing) {
      activateInMaximizedGroup(existing)
      return
    }
    const position = positionInMaximizedGroup()
    dockApi.addPanel({
      id: panelId,
      component: 'device',
      tabComponent: 'device-tab',
      title: label,
      params: { instanceId },
      ...(position ? { position } : {}),
    })
  })
  return instanceId
}

/**
 * Whether this instance already has a tab — NOT whether it is the active one. A
 * device that is somewhere in the tab strip has a home the user can find; a caller
 * that only wants to guarantee the device is reachable must not steal focus from
 * whatever the user actually came to the panel to look at.
 */
export function hasDeviceTab(instanceId: string): boolean {
  return dockApi?.panels.some((panel) => panel.id === `device-${instanceId}`) ?? false
}

export function closeDeviceTab(instanceId: string) {
  const panelId = `device-${instanceId}`
  removeMosaicOpen(panelId)
  dockApi?.panels.find((panel) => panel.id === panelId)?.api.close()
  // Only this tab's device. A second tab in the same session is still watching its
  // own, and releasing by session would take that one down with this one.
  const held = useDeviceInstanceStore.getState().byId[instanceId]?.deviceId
  useDeviceInstanceStore.getState().close(instanceId)
  if (held) void window.environment.deviceRelease(held)
}

export function closeMiniAppTab(instanceKey: string) {
  const panelId = `miniapp-${instanceKey}`
  removeMosaicOpen(panelId)
  if (!dockApi) return
  const existing = dockApi.panels.find((p) => p.id === panelId)
  if (existing) existing.api.close()
}

export function openBrowserTab(
  url = 'about:blank',
  reuseId?: string,
  owner?: string | null,
  /** `loopbackConnectionId`: the node whose `localhost` the tab means, `null` for this desktop; omit to decide from the URL and owner. */
  opts?: { background?: boolean; reveal?: boolean; profileId?: string; loopbackConnectionId?: string | null },
) {
  const resolvedOwner = owner !== undefined ? owner : (currentSessionIdGetter?.() ?? null)
  const normalizedUrl = normalizeUrl(url)
  if (opts?.loopbackConnectionId === undefined && !useBrowserStore.getState().tabs[reuseId ?? '']) {
    const environments = getCachedEnvironmentItems()
    // Only a remote session's loopback link depends on the list; read it once when nobody holds it.
    if (!environments && resolvedOwner && parseRemoteSessionKey(resolvedOwner) && isLoopbackUrl(normalizedUrl)) {
      void loadEnvironmentItems().catch(() => []).then((items) => {
        openBrowserTab(url, reuseId, resolvedOwner, { ...opts, loopbackConnectionId: defaultLoopbackTarget(normalizedUrl, resolvedOwner, items) })
      })
      return
    }
    opts = { ...opts, loopbackConnectionId: defaultLoopbackTarget(normalizedUrl, resolvedOwner, environments) }
  }
  const profileState = useBrowserProfilesStore.getState()
  const profileId = opts?.profileId ?? (profileState.enabled ? profileState.userDefaultProfileId : 'default')
  const loopbackConnectionId = opts?.loopbackConnectionId ?? null
  void window.app?.ensureBrowserProfileSession?.(profileId, loopbackConnectionId)
  const browserId = reuseId ?? `browser-${crypto.randomUUID()}`
  useBrowserStore.getState().ensure(browserId, normalizedUrl, resolvedOwner, profileId, loopbackConnectionId)

  // A tab opened for a session the user isn't currently viewing must NOT land in
  // the live dock — the single dockview reflects the current session, so adding
  // here would surface another session's tab in the wrong activity panel. It is
  // materialized into its owner's layout when that session is next restored.
  const currentSession = currentSessionIdGetter?.() ?? null
  if (resolvedOwner != null && resolvedOwner !== currentSession) return

  if (opts?.reveal !== false) ensureVisible()
  const foreground = !opts?.background && opts?.reveal !== false
  recordMosaicOpen(browserId, () => openBrowserTab(url, browserId, resolvedOwner, opts))
  execOrDefer(() => {
    if (!dockApi) return
    const existing = dockApi.panels.find((p) => p.id === browserId)
    if (existing) {
      activateInMaximizedGroup(existing, opts?.background)
    } else {
      const position = positionInMaximizedGroup()
      dockApi.addPanel({
        id: browserId,
        component: 'browser',
        tabComponent: 'browser-tab',
        title: 'New Tab',
        params: { browserId, url },
        ...(opts?.background ? { inactive: true } : {}),
        ...(position ? { position } : {}),
      })
      if (foreground && isBlankUrl(url)) pendingOmniboxFocus.add(browserId)
    }
    // Foreground opens only: `reveal: false` is the agent's automation path and
    // `background` is Cmd+click, neither of which may take focus off the user.
    if (foreground) focusActivePanelContent()
  })
}

// When a session is restored, add dock panels for any browser tab it owns that a
// background open registered while another session was on screen. Keeps a session's
// agent-opened tabs confined to that session's activity panel.
export function materializeOwnedBrowserTabs(sessionId: string) {
  if (!dockApi) return
  const { tabs } = useBrowserStore.getState()
  for (const [id, tab] of Object.entries(tabs)) {
    if (tab.owner !== sessionId) continue
    if (dockApi.panels.find((p) => p.id === id)) continue
    const position = positionInMaximizedGroup()
    dockApi.addPanel({
      id,
      component: 'browser',
      tabComponent: 'browser-tab',
      title: tab.title || 'New Tab',
      params: { browserId: id, url: tab.url },
      ...(position ? { position } : {}),
    })
  }
}

export async function openTerminalTab(projectPath: string, sessionId?: string, opts?: { cwd?: string }) {
  ensureVisible()
  const item = await window.terminal.create({ projectPath, sessionId, openedInActivity: true, ...(opts?.cwd ? { cwd: opts.cwd } : {}) })
  revealTerminalTabInActivity(item)
}

export const terminalPanelId = (terminalId: string) => `terminal-${terminalId}`

function addTerminalPanel(item: { terminalId: string; title?: string }) {
  if (!dockApi) return
  const position = positionInMaximizedGroup()
  dockApi.addPanel({
    id: terminalPanelId(item.terminalId),
    component: 'terminal',
    tabComponent: 'terminal-tab',
    title: item.title || 'Terminal',
    params: { terminalId: item.terminalId },
    ...(position ? { position } : {}),
  })
}

/**
 * Show an existing PTY as an activity-panel tab.
 *
 * An agent-opened tab belongs to the session whose agent opened it
 * (`agentSessionId`). Like `openBrowserTab`, one owned by a session the user is
 * not viewing must not land in the live dock — it is materialized into its
 * owner's layout when that session is next restored.
 *
 * `reveal: false` is the agent path (`terminal_created` for an agent-opened PTY):
 * the tab is docked so it is there when the user looks, but the panel is not
 * forced open — the same contract as `openBrowserTab`'s automation path, so a
 * command the agent runs no longer yanks the layout while the user reads chat.
 * User actions (the launcher, the tool row's reveal) keep the default.
 */
export function revealTerminalTabInActivity(item: { terminalId: string; title?: string; agentSessionId?: string }, opts?: { reveal?: boolean }) {
  const owner = terminalLayoutOwner(item)
  if (owner != null) recordDockOpener(owner, terminalPanelId(item.terminalId), 'agent')
  if (owner != null && owner !== (currentSessionIdGetter?.() ?? null)) return
  if (opts?.reveal !== false) ensureVisible()
  const panelId = terminalPanelId(item.terminalId)
  execOrDefer(() => {
    if (!dockApi) return
    const existing = dockApi.panels.find((p) => p.id === panelId)
    if (existing) activateInMaximizedGroup(existing)
    else addTerminalPanel(item)
  })
}

/**
 * When a session is restored, dock the agent-opened terminals it owns and drop
 * dock tabs whose PTY died while the session was off screen.
 *
 * Main is the source of truth for PTYs, so this reads the live list rather
 * than a renderer registry; the session check after the await guards against
 * the user switching again before the list arrives.
 */
export function materializeOwnedTerminalTabs(sessionId: string) {
  if (!dockApi) return
  void window.terminal.list().then((items) => {
    if (!dockApi || (currentSessionIdGetter?.() ?? null) !== sessionId) return
    const remoteItems = Object.values(useTerminalStore.getState().byProject).flatMap(project => project.tabs).filter(item => parseRemoteTerminalKey(item.terminalId))
    items = [...new Map([...items, ...remoteItems].map(item => [item.terminalId, item])).values()]
    const live = new Set(items.map((item) => item.terminalId))
    for (const panel of [...dockApi.panels]) {
      if (!panel.id.startsWith('terminal-')) continue
      const terminalId = (panel.params as { terminalId?: string } | undefined)?.terminalId
      if (terminalId && !live.has(terminalId)) dropActivityTerminalTab(terminalId)
    }
    for (const item of items) {
      if (terminalLayoutOwner(item) !== sessionId || item.status !== 'running') continue
      recordDockOpener(sessionId, terminalPanelId(item.terminalId), 'agent')
      if (dockApi.panels.some((p) => p.id === terminalPanelId(item.terminalId))) continue
      addTerminalPanel(item)
    }
  })
}

export function closeActivityTerminalTab(terminalId: string) {
  void window.terminal.kill(terminalId)
  dropActivityTerminalTab(terminalId)
}

/**
 * The PTY is already gone (`terminal_exited`: the agent closed its tab, the
 * user typed `exit`, main killed it) — drop the dock tab that showed it. The
 * bottom panel removes its tab from the store on the same event; without this
 * the activity dock kept a dead "[process exited]" screen open.
 */
export function dropActivityTerminalTab(terminalId: string) {
  disposeActivityTermInstance(terminalId)
  dockApi?.panels.find((p) => p.id === terminalPanelId(terminalId))?.api.close()
}

export function closeBrowserTab(browserId: string) {
  removeMosaicOpen(browserId)
  const existing = dockApi?.panels.find((p) => p.id === browserId)
  existing?.api.close()
  useBrowserStore.getState().remove(browserId)
}

/** Fullscreen opens a transient standard tab, maximized unless the user chose the panel. */
export function openMcpAppTab(appInstanceId: string, maximized = true): void {
  useMcpAppLayout.getState().setMode(appInstanceId, 'fullscreen', maximized)
}

export function closeMcpAppTab(appInstanceId: string): void {
  useMcpAppLayout.getState().setMode(appInstanceId, 'inline')
}

export function maximizeActivityPanel() {
  ensureVisible()
  const panel = dockApi?.activePanel
  if (!panel || panel.api.isMaximized()) return
  panel.api.maximize()
  useActivityPanelStore.getState().setMaximizedGroup(panel.group.id)
}

export function exitMaximizedDock(panel?: IDockviewPanel): void {
  const api = dockApi
  if (!api) return
  const dockedWidth = useActivityPanelStore.getState().panelWidth
  const height = api.height
  if (dockedWidth > 0 && height > 0 && api.width !== dockedWidth) {
    api.layout(dockedWidth, height)
  }
  if (panel) panel.api.exitMaximized()
  else api.exitMaximizedGroup()
  const inner = document.querySelector<HTMLElement>('[data-activity-inner]')
  if (inner && inner.clientWidth > 0 && inner.clientHeight > 0) {
    api.layout(inner.clientWidth, inner.clientHeight)
  }
}

export function toggleMaximizedActivityGroup(panelId: string) {
  ensureVisible()
  const panel = dockApi?.panels.find((candidate) => candidate.id === panelId)
  if (!panel) return
  if (panel.api.isMaximized()) {
    exitMaximizedDock(panel)
    useActivityPanelStore.getState().setMaximizedGroup(null)
  } else {
    panel.api.maximize()
    useActivityPanelStore.getState().setMaximizedGroup(panel.group.id)
  }
}

/** Make a tab the focused one and show the panel. False when the dock has no such tab. */
export function focusActivityTab(panelId: string): boolean {
  const panel = dockApi?.panels.find((candidate) => candidate.id === panelId)
  if (!panel) return false
  ensureVisible()
  activateInMaximizedGroup(panel)
  return true
}

type GridNode = { type: 'leaf' | 'branch'; data: unknown }

/** Group ids in on-screen order (`api.groups` is creation order). */
function groupIdsInLayout(node: GridNode, out: string[] = []): string[] {
  if (node.type === 'leaf') out.push((node.data as { id: string }).id)
  else for (const child of node.data as GridNode[]) groupIdsInLayout(child, out)
  return out
}

/** The dock's groups in on-screen order. Snapshot group indices follow this. */
export function groupsInLayoutOrder(): DockviewGroupPanel[] {
  const api = dockApi
  if (!api) return []
  const byId = new Map(api.groups.map((group) => [group.id, group]))
  return groupIdsInLayout(api.toJSON().grid.root as GridNode).flatMap((id) => byId.get(id) ?? [])
}

export type ActivityTabDirection = 'left' | 'right' | 'up' | 'down' | 'into'

const DOCK_POSITIONS = { left: 'left', right: 'right', up: 'top', down: 'bottom', into: 'center' } as const

/**
 * Move a tab beside a group — into a new group on that side — or into it, at `index`
 * among its tabs. `group` defaults to the tab's own: splitting it off, or reordering.
 *
 * A tab alone in its group is placed beside the group before it (or after it)
 * instead — that is how a top/bottom pair turns side by side. Moving it beside its
 * own group would make dockview drop that group before placing the tab against it
 * ("Invalid grid element"), losing the tab. False when there is no such tab, or
 * nothing to put it beside.
 */
export function moveActivityTab(
  panelId: string,
  move: { group?: DockviewGroupPanel; direction: ActivityTabDirection; index?: number },
): boolean {
  const api = dockApi
  const panel = api?.panels.find((candidate) => candidate.id === panelId)
  if (!api || !panel) return false
  let target = move.group ?? panel.group
  if (target === panel.group && panel.group.panels.length < 2) {
    if (move.direction === 'into') return true
    const order = groupsInLayoutOrder()
    const at = order.indexOf(panel.group)
    const neighbour = order[at - 1] ?? order[at + 1]
    if (!neighbour) return false
    target = neighbour
  }
  ensureVisible()
  // A maximized group hides every other group, so the moved tab could land unseen.
  if (api.hasMaximizedGroup()) {
    exitMaximizedDock()
    useActivityPanelStore.getState().setMaximizedGroup(null)
  }
  panel.api.moveTo({ group: target, position: DOCK_POSITIONS[move.direction], ...(move.index !== undefined ? { index: move.index } : {}) })
  return true
}

/** Move a tab into a new group beside its current one; see {@link moveActivityTab}. */
export function splitActivityTab(panelId: string, direction: 'right' | 'below'): boolean {
  return moveActivityTab(panelId, { direction: direction === 'right' ? 'right' : 'down' })
}

/** Maximize a tab's group, or the active tab's when none is named. */
export function maximizeActivityTab(panelId?: string): boolean {
  const panel = panelId ? dockApi?.panels.find((candidate) => candidate.id === panelId) : dockApi?.activePanel
  if (!panel) return false
  ensureVisible()
  if (!panel.api.isActive) panel.api.setActive()
  if (!panel.api.isMaximized()) panel.api.maximize()
  useActivityPanelStore.getState().setMaximizedGroup(panel.group.id)
  return true
}

/** Leave the maximized group, if any. */
export function restoreActivityPanel(): void {
  const panel = dockApi?.panels.find((candidate) => candidate.api.isMaximized())
  if (panel) exitMaximizedDock(panel)
  useActivityPanelStore.getState().setMaximizedGroup(null)
}

/** Close a tab the way its own close button does, so its webview, PTY or device is released too. */
export function closeActivityTab(panelId: string): boolean {
  const panel = dockApi?.panels.find((candidate) => candidate.id === panelId)
  if (!panel) {
    // A browser tab may exist only in the store until its owner's layout is restored.
    if (!useBrowserStore.getState().tabs[panelId]) return false
    closeBrowserTab(panelId)
    return true
  }
  const params = (panel.params ?? {}) as Record<string, string | undefined>
  switch (panel.view.contentComponent) {
    case 'browser':
      closeBrowserTab(panelId)
      return true
    case 'terminal':
      if (params.terminalId) closeActivityTerminalTab(params.terminalId)
      return true
    case 'device':
      if (params.instanceId) closeDeviceTab(params.instanceId)
      return true
    case 'miniapp':
      if (params.instanceKey) closeMiniAppTab(params.instanceKey)
      return true
    default:
      panel.api.close()
      return true
  }
}
