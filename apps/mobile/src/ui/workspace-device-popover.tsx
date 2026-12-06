import { useEffect, useId, useRef, useState } from 'react'
import { BackHandler, Keyboard, Pressable, ScrollView, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMobileLocale } from '../i18n/context'
import { useMobileTheme } from '../theme/context'
import { useMenuHost } from './menu-host'
import type { AnchorRect } from './popover-layout'
import { WorkspaceDevicePanel, type WorkspaceDevicePanelProps } from './workspace-device-panel'

export interface WorkspaceDevicePopoverProps extends Omit<WorkspaceDevicePanelProps, 'layout' | 'onClose'> {
  visible: boolean
  anchor: AnchorRect | null
  onDismiss: () => void
  width?: number
  maxHeight?: number
}

const DEFAULT_POPOVER_WIDTH = 320
const DEFAULT_POPOVER_MAX_HEIGHT = 460

export function computeWorkspacePopoverFrame(
  anchor: AnchorRect | null,
  viewport: { width: number; height: number; top: number; bottom: number },
  desiredWidth = DEFAULT_POPOVER_WIDTH,
  maxHeight = DEFAULT_POPOVER_MAX_HEIGHT,
  contentHeight = maxHeight,
): { left: number; top: number; width: number; maxHeight: number } {
  const margin = 8
  const width = Math.max(0, Math.min(desiredWidth, viewport.width - margin * 2))
  const minTop = viewport.top + margin
  const maxBottom = Math.max(minTop, viewport.height - viewport.bottom - margin)
  const totalAvailable = Math.max(0, maxBottom - minTop)
  const targetHeight = Math.min(maxHeight, Math.max(120, contentHeight))

  if (!anchor || (anchor.width === 0 && anchor.height === 0 && anchor.x === 0 && anchor.y === 0)) {
    const fallbackTop = Math.min(minTop + 48, Math.max(minTop, maxBottom - Math.min(targetHeight, totalAvailable)))
    return {
      left: Math.max(margin, Math.round((viewport.width - width) / 2)),
      top: fallbackTop,
      width,
      maxHeight: Math.min(maxHeight, Math.max(0, maxBottom - fallbackTop)),
    }
  }

  const centeredLeft = anchor.x + anchor.width / 2 - width / 2
  const left = Math.max(margin, Math.min(Math.round(centeredLeft), viewport.width - width - margin))
  const belowTop = Math.max(minTop, anchor.y + anchor.height + margin)
  const belowSpace = Math.max(0, maxBottom - belowTop)
  const aboveBottom = Math.min(maxBottom, anchor.y - margin)
  const aboveSpace = Math.max(0, aboveBottom - minTop)

  if (belowSpace >= Math.min(targetHeight, 200) || belowSpace >= aboveSpace) {
    return {
      left,
      top: belowTop,
      width,
      maxHeight: Math.min(maxHeight, belowSpace),
    }
  }

  const resolvedMaxHeight = Math.min(maxHeight, aboveSpace)
  const renderedHeight = Math.min(targetHeight, resolvedMaxHeight)
  return {
    left,
    top: Math.max(minTop, aboveBottom - renderedHeight),
    width,
    maxHeight: resolvedMaxHeight,
  }
}

export function WorkspaceDevicePopover(props: WorkspaceDevicePopoverProps) {
  const host = useMenuHost()
  const id = useId()
  const latestRef = useRef(props)
  latestRef.current = props

  const hasViewChange = Boolean(props.onViewChange)
  const hasSelectCheckout = Boolean(props.onSelectEnvironmentCheckout)
  const hasClone = Boolean(props.onCloneToEnvironment)
  const hasBrowse = Boolean(props.onBrowseEnvironmentProjects)
  const hasSwitchBranch = Boolean(props.onSwitchBranch)
  const hasCreateBranch = Boolean(props.onCreateBranch)
  const hasWorktreeChange = Boolean(props.onWorktreeSelectionChange)
  const hasFullBranch = Boolean(props.onOpenFullBranchPicker)
  const hasFullWorktree = Boolean(props.onOpenFullWorktreePicker)

  useEffect(() => {
    if (!props.visible) {
      host.hide(id)
      return
    }
    const current = latestRef.current
    host.show(
      id,
      <WorkspaceDevicePopoverSurface
        anchor={current.anchor}
        width={current.width ?? DEFAULT_POPOVER_WIDTH}
        maxHeight={current.maxHeight ?? DEFAULT_POPOVER_MAX_HEIGHT}
        onDismiss={() => latestRef.current.onDismiss()}
        panelProps={{
          visible: current.visible,
          buckets: current.buckets,
          currentEnvironmentId: current.currentEnvironmentId,
          currentProject: current.currentProject,
          isGitRepo: current.isGitRepo,
          hasStartedSession: current.hasStartedSession,
          initialView: current.initialView,
          initialTab: current.initialTab,
          branches: current.branches,
          currentBranch: current.currentBranch,
          dirty: current.dirty,
          worktreeSelection: current.worktreeSelection,
          gitInfo: current.gitInfo,
          worktreeInfo: current.worktreeInfo,
          worktreeDirty: current.worktreeDirty,
          checkedOutBranches: current.checkedOutBranches,
          onViewChange: hasViewChange
            ? (view) => latestRef.current.onViewChange?.(view)
            : undefined,
          onSelectEnvironmentCheckout: hasSelectCheckout
            ? (bucket, matched) => latestRef.current.onSelectEnvironmentCheckout?.(bucket, matched)
            : undefined,
          onCloneToEnvironment: hasClone
            ? (bucket, originUrl) => latestRef.current.onCloneToEnvironment?.(bucket, originUrl)
            : undefined,
          onBrowseEnvironmentProjects: hasBrowse
            ? (bucket) => latestRef.current.onBrowseEnvironmentProjects?.(bucket)
            : undefined,
          onSwitchBranch: hasSwitchBranch
            ? (branch) => latestRef.current.onSwitchBranch!(branch)
            : undefined,
          onCreateBranch: hasCreateBranch
            ? (branch) => latestRef.current.onCreateBranch!(branch)
            : undefined,
          onWorktreeSelectionChange: hasWorktreeChange
            ? (selection) => latestRef.current.onWorktreeSelectionChange?.(selection)
            : undefined,
          onOpenFullBranchPicker: hasFullBranch
            ? () => latestRef.current.onOpenFullBranchPicker?.()
            : undefined,
          onOpenFullWorktreePicker: hasFullWorktree
            ? () => latestRef.current.onOpenFullWorktreePicker?.()
            : undefined,
        }}
      />,
    )
  }, [
    host,
    id,
    props.visible,
    props.anchor,
    props.width,
    props.maxHeight,
    props.buckets,
    props.currentEnvironmentId,
    props.currentProject,
    props.isGitRepo,
    props.hasStartedSession,
    props.initialView,
    props.initialTab,
    props.branches,
    props.currentBranch,
    props.dirty,
    props.worktreeSelection,
    props.gitInfo,
    props.worktreeInfo,
    props.worktreeDirty,
    props.checkedOutBranches,
    hasViewChange,
    hasSelectCheckout,
    hasClone,
    hasBrowse,
    hasSwitchBranch,
    hasCreateBranch,
    hasWorktreeChange,
    hasFullBranch,
    hasFullWorktree,
  ])

  useEffect(() => () => host.hide(id), [host, id])
  return null
}

function WorkspaceDevicePopoverSurface(props: {
  anchor: AnchorRect | null
  width: number
  maxHeight: number
  onDismiss: () => void
  panelProps: Omit<WorkspaceDevicePanelProps, 'layout' | 'onClose'>
}) {
  const { tokens: { colors, radius, shadows, spacing } } = useMobileTheme()
  const { t } = useMobileLocale()
  const viewport = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const [keyboardTop, setKeyboardTop] = useState<number | null>(Keyboard.metrics()?.screenY ?? null)
  const [contentHeight, setContentHeight] = useState(props.maxHeight)

  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      props.onDismiss()
      return true
    })
    return () => back.remove()
  }, [props.onDismiss])

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (event) => {
      setKeyboardTop(event.endCoordinates.screenY)
    })
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardTop(null)
    })
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])

  const frame = computeWorkspacePopoverFrame(
    props.anchor,
    {
      width: viewport.width,
      height: Math.min(viewport.height, keyboardTop ?? viewport.height),
      top: insets.top,
      bottom: keyboardTop == null ? insets.bottom : 0,
    },
    props.width,
    props.maxHeight,
    contentHeight,
  )

  return (
    <View
      testID="workspace-device-popover-overlay"
      accessibilityViewIsModal
      onAccessibilityEscape={props.onDismiss}
      style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
    >
      <Pressable
        testID="workspace-device-popover-backdrop"
        accessibilityRole="button"
        accessibilityLabel={`${t('Close')} ${t('Workspace')}`}
        onPress={props.onDismiss}
        style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
      />
      <View
        testID="workspace-device-popover-card"
        style={{
          position: 'absolute',
          left: frame.left,
          top: frame.top,
          width: frame.width,
          maxHeight: frame.maxHeight,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: radius.lg,
          backgroundColor: colors.surface,
          overflow: 'hidden',
          ...shadows.popover,
        }}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          bounces={false}
          onContentSizeChange={(_, height) => setContentHeight(height + 2)}
          contentContainerStyle={{ padding: spacing.md }}
        >
          <WorkspaceDevicePanel
            {...props.panelProps}
            layout="popover"
            onClose={props.onDismiss}
          />
        </ScrollView>
      </View>
    </View>
  )
}
