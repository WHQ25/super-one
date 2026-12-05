import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from 'react'
import type { DockviewApi, IDockviewGroupPanel } from 'dockview-core'
import { useAppStore } from '@/stores/app'
import { selectPanelFillsWindow, useActivityPanelStore } from '@/stores/activity-panel'
import { useFullscreen } from '@/hooks/useFullscreen'
import { useLayoutControlsWidth } from '@/components/coding/LayoutToggle'
import { WindowsCaptionControls } from '@/components/shell/WindowsCaptionControls'
import { CARD_HEADER_CHROME } from '@/lib/layout-constants'
import { cn } from '@superone/ui/lib/utils'

interface HeaderGroups {
  topLeft: string | null
  topRight: string | null
}

const HeaderGroupContext = createContext<HeaderGroups>({ topLeft: null, topRight: null })

interface GridNodeLike {
  visible?: boolean
  data: GridNodeLike[] | { id: string }
}

function findCornerGroupId(root: GridNodeLike, horizontal: boolean, corner: 'topLeft' | 'topRight'): string | null {
  let node: GridNodeLike | undefined = root
  let isHorizontal = horizontal
  while (node && Array.isArray(node.data)) {
    const visible: GridNodeLike[] = node.data.filter((entry) => entry.visible !== false)
    if (visible.length === 0) return null
    node = corner === 'topRight' && isHorizontal ? visible[visible.length - 1] : visible[0]
    isHorizontal = !isHorizontal
  }
  return node && !Array.isArray(node.data) ? node.data.id : null
}

export function ActivityHeaderGroupProvider({ api, children }: { api: DockviewApi | null; children: ReactNode }) {
  const subscribe = useCallback((onChange: () => void) => {
    if (!api) return () => {}
    const subscriptions = [api.onDidLayoutChange(onChange), api.onDidMaximizedGroupChange(onChange)]
    return () => subscriptions.forEach((subscription) => subscription.dispose())
  }, [api])
  const getSnapshot = useCallback(() => {
    if (!api) return ''
    const maximized = api.groups.find((group) => group.api.isMaximized())
    if (maximized) return `${maximized.id}|${maximized.id}`
    const grid = api.toJSON().grid
    const root = grid.root as unknown as GridNodeLike
    const horizontal = grid.orientation === 'HORIZONTAL'
    const topLeft = findCornerGroupId(root, horizontal, 'topLeft') ?? ''
    const topRight = findCornerGroupId(root, horizontal, 'topRight') ?? ''
    return `${topLeft}|${topRight}`
  }, [api])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const [rawLeft, rawRight] = snapshot.split('|')
  const value: HeaderGroups = {
    topLeft: rawLeft || null,
    topRight: rawRight || null,
  }
  return <HeaderGroupContext.Provider value={value}>{children}</HeaderGroupContext.Provider>
}

export function useActivityHeaderLayout() {
  const showSidebar = useAppStore(s => s.showSidebar)
  const side = useActivityPanelStore(s => s.side)
  const fillsWindow = useActivityPanelStore(selectPanelFillsWindow)
  const isFullscreen = useFullscreen()
  const isMac = window.app.platform === 'darwin'
  const isWin = window.app.platform === 'win32'
  return {
    isMac,
    isWin,
    hostsLayoutToggle: (fillsWindow || side === 'left') && !((isMac || isWin) && showSidebar),
    needsTrafficLightPadding: isMac && !isFullscreen && !showSidebar && (fillsWindow || side === 'left'),
    hostsWindowsCaptionControls: isWin && (fillsWindow || side === 'right'),
  }
}

export function ActivityHeaderPrefix({ group }: { group?: IDockviewGroupPanel }) {
  const { topLeft } = useContext(HeaderGroupContext)
  const { hostsLayoutToggle, needsTrafficLightPadding } = useActivityHeaderLayout()
  const controlsWidth = useLayoutControlsWidth()
  if (!hostsLayoutToggle || (group && group.id !== topLeft)) return null
  return (
    <div
      data-activity-controls-spacer=""
      className={cn('flex h-full shrink-0 items-center', needsTrafficLightPadding ? CARD_HEADER_CHROME.MAC_PADDING_LEFT : 'pl-2')}
    >
      {needsTrafficLightPadding && <div data-traffic-light-padding className={cn('h-full shrink-0', CARD_HEADER_CHROME.TRAFFIC_LIGHT_SPACER)} />}
      <div data-layout-controls-spacer="" className="h-full shrink-0" style={{ width: controlsWidth }} />
    </div>
  )
}

export function ActivityHeaderRightActions({ group }: { group?: IDockviewGroupPanel }) {
  const { topRight } = useContext(HeaderGroupContext)
  const { hostsWindowsCaptionControls } = useActivityHeaderLayout()
  if (!hostsWindowsCaptionControls || (group && group.id !== topRight)) return null
  return (
    <div className="flex h-full shrink-0 items-center pr-2">
      <WindowsCaptionControls />
    </div>
  )
}
