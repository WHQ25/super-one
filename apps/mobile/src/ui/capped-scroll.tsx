import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ScrollView, View } from 'react-native'
import { Canvas, LinearGradient, Rect, vec } from '@shopify/react-native-skia'
import { useMobileTheme } from '../theme/context'
import { useLatestRef } from '../use-latest-ref'

/** Desktop `scroll-edge-fade-y` is 24px and only on an edge that still hides rows. */
const EDGE_FADE = 24

/** A list that fits has neither fade. Each edge fades only while it still clips a row. */
export function sessionListFades(scrollY: number, viewport: number, content: number): { top: boolean; bottom: boolean } {
  const overflows = content > viewport + 1
  return {
    top: overflows && scrollY > 1,
    bottom: overflows && scrollY + viewport < content - 1,
  }
}

/**
 * A scroller held at a fixed height inside the drawer's own scroller. A
 * clipped edge fades, and only while it still hides content.
 */
export function CappedScroll(props: {
  /** Frame height. Omit it until the content is measured; the frame then stops at `maxHeight`. */
  height?: number
  maxHeight?: number
  contentHeight: number
  /** False leaves the drag to the drawer, for content that fits. */
  scrollEnabled?: boolean
  testID?: string
  /** Prefix of the `-top` / `-bottom` fade ids. */
  fadeTestID?: string
  onScroll?: (scrollY: number) => void
  children: ReactNode
}) {
  const { tokens: { colors } } = useMobileTheme()
  const [width, setWidth] = useState(0)
  const [fades, setFades] = useState({ top: false, bottom: false })
  const scrollY = useRef(0)
  const fadesRef = useRef(fades)
  // An unmeasured frame has no known viewport, so it reports no clipped edge.
  const viewportRef = useLatestRef(props.height ?? props.contentHeight)
  const contentRef = useLatestRef(props.contentHeight)
  const fadeTestID = props.fadeTestID ?? 'session-list-fade'

  const publishFades = useCallback((y: number) => {
    const next = sessionListFades(y, viewportRef.current, contentRef.current)
    if (next.top === fadesRef.current.top && next.bottom === fadesRef.current.bottom) return
    fadesRef.current = next
    setFades(next)
  }, [viewportRef, contentRef])

  useEffect(() => { publishFades(scrollY.current) }, [props.height, props.contentHeight, publishFades])

  // ScrollView's own style grows (`flexGrow: 1`). Inside the drawer's scroller
  // that growth becomes an empty band, so the frame stays at the capped height.
  const frame = {
    ...(props.height != null ? { height: props.height } : { maxHeight: props.maxHeight }),
    flexGrow: 0,
    flexShrink: 0,
  }
  return (
    <View
      style={frame}
      onLayout={(event) => {
        const next = Math.round(event.nativeEvent.layout.width)
        setWidth((current) => current === next ? current : next)
      }}
    >
      <ScrollView
        testID={props.testID}
        style={frame}
        nestedScrollEnabled
        scrollEnabled={props.scrollEnabled}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={(event) => {
          scrollY.current = event.nativeEvent.contentOffset.y
          props.onScroll?.(scrollY.current)
          publishFades(scrollY.current)
        }}
      >
        {props.children}
      </ScrollView>
      {fades.top ? <EdgeFade edge="top" testID={`${fadeTestID}-top`} color={colors.surface} width={width} /> : null}
      {fades.bottom ? <EdgeFade edge="bottom" testID={`${fadeTestID}-bottom`} color={colors.surface} width={width} /> : null}
    </View>
  )
}

/** Solid at the clipped edge, clear 24px in. The drawer and the tablet pane are both `surface`. */
function EdgeFade(props: { edge: 'top' | 'bottom'; testID: string; color: string; width: number }) {
  const atTop = props.edge === 'top'
  return (
    <View
      pointerEvents="none"
      testID={props.testID}
      style={{ position: 'absolute', left: 0, right: 0, height: EDGE_FADE, ...(atTop ? { top: 0 } : { bottom: 0 }) }}
    >
      {props.width > 0 ? <Canvas style={{ width: props.width, height: EDGE_FADE }}>
        <Rect x={0} y={0} width={props.width} height={EDGE_FADE}>
          <LinearGradient
            start={vec(0, atTop ? 0 : EDGE_FADE)}
            end={vec(0, atTop ? EDGE_FADE : 0)}
            colors={[props.color, `${props.color}00`]}
          />
        </Rect>
      </Canvas> : null}
    </View>
  )
}
