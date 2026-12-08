import { useCallback, useEffect, useMemo, useState } from 'react'
import { Animated, BackHandler, Keyboard, PanResponder, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { foldableContentInsets, isInnerFoldableWindow } from '../layout-state'
import { focusBack } from '../sidebar-focus-state'
import { useLatestRef } from '../use-latest-ref'
import type { DeviceStatus, ReconnectInfo } from '../device-status'
import { useMobileTheme } from '../theme/context'
import { SwipeRevealProvider, useSwipeRevealScope } from '../ui/swipe-reveal-scope'
import { useMobileLocale } from '../i18n/context'
import { SidebarDeviceFooter } from './sidebar-device-footer'
import { WorkspaceList, type WorkspaceListProps } from './workspace-list'

export type WorkspaceDrawerProps = Omit<WorkspaceListProps, 'onLeave'> & {
  onDismiss: () => void
  meshName?: string | null
  deviceName?: string
  deviceStatus?: DeviceStatus
  reconnect?: ReconnectInfo | null
  onDisconnect?: () => void
  onOpenAppSettings: () => void
}

const CLOSE_MS = 160

export function WorkspaceDrawer(props: WorkspaceDrawerProps) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const { width, height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const fold = isInnerFoldableWindow(width, height) ? foldableContentInsets(insets) : null

  const panelWidth = Math.min(width - 40, 360)
  // The panel's own offset, so the same drag that pulled it out can push it
  // back. The scrim fades on its own value so a drag can leave it in place.
  const [slide] = useState(() => new Animated.Value(-panelWidth))
  const [scrim] = useState(() => new Animated.Value(0))
  // Stays mounted through the close animation; a `Modal` did the same natively.
  const [mounted, setMounted] = useState(props.visible)
  const { onDismiss, visible } = props
  const settleOpen = useCallback(
    () => { Animated.spring(slide, { toValue: 0, useNativeDriver: true, bounciness: 0, speed: 18 }).start() },
    [slide],
  )
  const closeOut = useCallback((done?: () => void) => {
    Animated.timing(scrim, { toValue: 0, duration: CLOSE_MS, useNativeDriver: true }).start()
    Animated.timing(slide, { toValue: -panelWidth, duration: CLOSE_MS, useNativeDriver: true }).start(done)
  }, [panelWidth, scrim, slide])
  useEffect(() => {
    if (visible) {
      slide.setValue(-panelWidth)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the panel is parked off-screen before it mounts, so it never paints mid-slide
      setMounted(true)
      Animated.timing(scrim, { toValue: 1, duration: CLOSE_MS, useNativeDriver: true }).start()
      settleOpen()
      return
    }
    closeOut(({ finished } = { finished: true }) => { if (finished) setMounted(false) })
  }, [visible, panelWidth, closeOut, scrim, settleOpen, slide])
  useEffect(() => {
    if (visible) Keyboard.dismiss()
  }, [visible])
  // Back climbs out of a focus one level at a time, like the rightward swipe,
  // before it closes the drawer. Android's edge-swipe back arrives here too.
  const focus = useLatestRef({ target: props.focusTarget, change: props.onFocusChange, cache: props.cache })
  useEffect(() => {
    if (!visible) return
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      const { target, change, cache } = focus.current
      if (target && change) {
        const next = focusBack(target)
        cache.rememberFolds({ focusTarget: next })
        change(next)
      } else onDismiss()
      return true
    })
    return () => back.remove()
  }, [visible, onDismiss, focus])
  const reveal = useSwipeRevealScope()
  const drag = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => {
      if (reveal.anyRevealed()) return false
      return gesture.dx < -8 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5
    },
    onPanResponderMove: (_, gesture) => { slide.setValue(Math.min(0, gesture.dx)) },
    onPanResponderRelease: (_, gesture) => {
      if (gesture.dx < -56 || gesture.vx < -0.5) {
        closeOut(onDismiss)
        return
      }
      settleOpen()
    },
    onPanResponderTerminate: settleOpen,
  }), [closeOut, onDismiss, reveal, settleOpen, slide])

  const leave = (run: () => void) => { props.onDismiss(); run() }

  if (!mounted) return null
  return <View
    testID="workspace-drawer"
    style={[StyleSheet.absoluteFill, { flexDirection: 'row' }]}
    pointerEvents={visible ? 'auto' : 'none'}
    accessibilityViewIsModal
  >
    <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim, opacity: scrim }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('Close workspace')} onPress={props.onDismiss} style={StyleSheet.absoluteFill} />
    </Animated.View>
    <Animated.View {...drag.panHandlers}
      style={{ width: panelWidth, backgroundColor: colors.surface, paddingTop: fold ? fold.sidebar : insets.top, paddingBottom: fold ? fold.detailBottom : insets.bottom,
        borderRightWidth: 1, borderRightColor: colors.border, transform: [{ translateX: slide }] }}>
      <SwipeRevealProvider scope={reveal}>
        <WorkspaceList {...props} onLeave={props.onDismiss} />
        <SidebarDeviceFooter
          meshName={props.meshName}
          deviceName={props.deviceName}
          deviceStatus={props.deviceStatus}
          reconnect={props.reconnect}
          onDisconnect={props.onDisconnect ? () => leave(props.onDisconnect!) : undefined}
          onOpenSettings={() => leave(props.onOpenAppSettings)}
        />
      </SwipeRevealProvider>
    </Animated.View>
  </View>
}
