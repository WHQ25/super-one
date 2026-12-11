import { useEffect, useState, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react-native'
import { Animated, Easing, type StyleProp, type ViewStyle } from 'react-native'
import { useIconMotion } from './use-icon-motion'

const SPIN_DURATION_MS = 1_100

/**
 * A lucide icon rotating at a steady rate. Follows the same motion gate as the
 * harness icons: it stops while the app is backgrounded and stays at its first
 * frame under Reduce Motion, so a screenshot is deterministic.
 */
export function SpinningIcon(props: {
  icon: LucideIcon
  size: number
  color: string
  strokeWidth?: number
  /** Slower than a busy spinner when the icon marks state rather than waiting. */
  durationMs?: number
}) {
  const Icon = props.icon
  return (
    <Spinning durationMs={props.durationMs}>
      <Icon color={props.color} size={props.size} strokeWidth={props.strokeWidth} />
    </Spinning>
  )
}

/** Any mark rotating under the same motion gate as `SpinningIcon`. */
export function Spinning(props: { durationMs?: number; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const animate = useIconMotion()
  const [spin] = useState(() => new Animated.Value(0))
  const duration = props.durationMs ?? SPIN_DURATION_MS

  useEffect(() => {
    if (!animate) return
    const loop = Animated.loop(Animated.timing(spin, {
      toValue: 1,
      duration,
      easing: Easing.linear,
      useNativeDriver: true,
    }))
    loop.start()
    return () => {
      loop.stop()
      spin.setValue(0)
    }
  }, [animate, duration, spin])

  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] })
  return <Animated.View style={[props.style, { transform: [{ rotate }] }]}>{props.children}</Animated.View>
}
