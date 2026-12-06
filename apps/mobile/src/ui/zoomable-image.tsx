import { useEffect, useMemo, useRef, useState } from 'react'
import type { ImageGenerationInfo } from '@superone/shared/agent-types'
import { Info, RotateCcw, RotateCw } from 'lucide-react-native'
import {
  ActivityIndicator,
  Animated,
  StyleSheet,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type NativeTouchEvent,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { FILE_PREVIEW_TEXT } from '../file-preview-state'
import { createImageGesture, IMAGE_GESTURE_RESPONDER_POLICY, type GestureTouch } from '../image-gesture'
import {
  IDENTITY_TRANSFORM,
  fitImage,
  quarterTurnTransform,
  rotationFitScale,
  settleTransform,
  type ImageTransform,
  type Size,
} from '../image-preview-state'
import { useMobileLocale } from '../i18n/context'
import type { ImageGenerationPorts } from '../image-generation-ports'
import { useMobileTheme } from '../theme/context'
import { AnchoredMenu, useMenuAnchor } from './anchored-menu'
import { IconButton } from './icon-button'
import { ImageInfoPanel } from './image-info-panel'
import { Text } from './text'
import { useFade } from './use-fade'
import { usePanResponder } from './use-pan-responder'
import { useLatestRef } from '../use-latest-ref'

function touchPoint(touch: NativeTouchEvent): GestureTouch {
  return { x: touch.pageX, y: touch.pageY }
}

function touchList(event: GestureResponderEvent): GestureTouch[] {
  const touches = event.nativeEvent.touches
  // A release event reports no active touches; fall back to the one that ended.
  return touches.length > 0 ? touches.map(touchPoint) : [touchPoint(event.nativeEvent)]
}

/**
 * The picture plus its gestures: pinch to zoom, two fingers to turn, drag to
 * pan, double tap to toggle the zoom, single tap to get the chrome out of the
 * way. Nothing here dismisses the viewer — that is the back button's job, so a
 * finger put down on the picture can never lose it.
 *
 * Transform state lives in refs and is pushed straight into `Animated.Value`s:
 * a pinch reports dozens of moves a second, and a React render per move would
 * make it stutter. Rotation is a pure transform too — the picture is laid out
 * once at its upright fit and `rotationFitScale` scales it back inside the
 * screen — so a whole turn stays on the native driver.
 */
export function ZoomableImage({ src, label, generation, generationPorts, chromeVisible, onToggleChrome }: {
  src: string
  label: string
  /**
   * For a generated image: what the info button's panel shows. The button
   * only exists when this does — a screenshot has nothing to say about itself.
   */
  generation?: ImageGenerationInfo
  /** Host access for the panel's reference thumbs and provider labels. */
  generationPorts?: ImageGenerationPorts
  /** Whether the overlay chrome is showing; the rotate bar rides along with it. */
  chromeVisible: boolean
  onToggleChrome: () => void
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  const insets = useSafeAreaInsets()
  const { width, height } = useWindowDimensions()
  const info = useMenuAnchor()
  const [imageSize, setImageSize] = useState<Size | null>(null)
  const [failed, setFailed] = useState(false)

  const viewport: Size = { width, height }
  const fitted = fitImage(viewport, imageSize ?? viewport)
  // The gesture reads the live layout from here at every event.
  const layout = useLatestRef({ viewport, fitted })

  const [scale] = useState(() => new Animated.Value(1))
  const [translateX] = useState(() => new Animated.Value(0))
  const [translateY] = useState(() => new Animated.Value(0))
  const [rotation] = useState(() => new Animated.Value(0))
  // Degrees in, a rotation string out; the identity range extrapolates, so it
  // covers a turn past 360° or below zero without any wrapping.
  const rotate = useMemo(() => rotation.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '1deg'] }), [rotation])
  const transform = useRef<ImageTransform>(IDENTITY_TRANSFORM)

  /** The scale actually rendered: the user's zoom on top of the turned fit. */
  const renderedScale = (next: ImageTransform) =>
    rotationFitScale(next.rotation, layout.current.viewport, layout.current.fitted) * next.scale
  const apply = (next: ImageTransform) => {
    transform.current = next
    scale.setValue(renderedScale(next))
    translateX.setValue(next.translate.x)
    translateY.setValue(next.translate.y)
    rotation.setValue(next.rotation)
  }
  const animateTo = (next: ImageTransform) => {
    const rendered = renderedScale(next)
    transform.current = next
    const spring = (value: Animated.Value, toValue: number) => Animated.spring(value, { toValue, useNativeDriver: true, speed: 20, bounciness: 4 })
    Animated.parallel([
      spring(scale, rendered),
      spring(translateX, next.translate.x),
      spring(translateY, next.translate.y),
      spring(rotation, next.rotation),
    ]).start()
  }
  const animateRef = useLatestRef(animateTo)

  // The fit changes when the bytes report their size and again on every device
  // rotation; a picture zoomed or turned at the time has to settle into it.
  useEffect(() => {
    animateRef.current(settleTransform(transform.current, { width, height }, layout.current.fitted))
  }, [width, height, imageSize, layout, animateRef])

  // Built once: a pinch in progress lives in the gesture between events.
  const live = useLatestRef({ transform: () => transform.current, apply, animateTo, onToggleChrome })
  const [gesture] = useState(() => createImageGesture({
    layout: () => layout.current,
    current: () => live.current.transform(),
    apply: (next) => live.current.apply(next),
    animateTo: (next) => live.current.animateTo(next),
    onSingleTap: () => live.current.onToggleChrome(),
    now: Date.now,
  }))

  const responder = usePanResponder({
    ...IMAGE_GESTURE_RESPONDER_POLICY,
    onPanResponderGrant: (event) => gesture.grant(touchList(event)),
    onPanResponderMove: (event) => gesture.move(touchList(event)),
    onPanResponderRelease: (event) => gesture.release(touchPoint(event.nativeEvent)),
    onPanResponderTerminate: () => gesture.terminate(),
  })

  const barOpacity = useFade(chromeVisible)
  const turn = (quarters: number) => animateTo(quarterTurnTransform(transform.current, quarters))

  return (
    <View style={styles.stage} {...responder.panHandlers}>
      {failed ? (
        <Text style={{ color: colors.mutedForeground }}>{t(FILE_PREVIEW_TEXT.imageFailed)}</Text>
      ) : (
        <Animated.Image
          accessibilityRole="image"
          accessibilityLabel={label}
          source={{ uri: src }}
          resizeMode="contain"
          onLoad={(event) => {
            const source = event.nativeEvent.source
            if (source?.width && source?.height) setImageSize({ width: source.width, height: source.height })
            else setImageSize(viewport)
          }}
          onError={() => setFailed(true)}
          style={{ width: fitted.width, height: fitted.height, transform: [{ translateX }, { translateY }, { scale }, { rotate }] }}
        />
      )}
      {!imageSize && !failed ? (
        <View style={styles.spinner} pointerEvents="none">
          <ActivityIndicator color={colors.mutedForeground} />
        </View>
      ) : null}
      {failed ? null : (
        <Animated.View
          pointerEvents={chromeVisible ? 'box-none' : 'none'}
          style={[styles.bar, {
            bottom: insets.bottom + 16,
            paddingLeft: insets.left,
            paddingRight: insets.right,
            opacity: barOpacity,
          }]}
        >
          <View style={[styles.barInner, { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radius.pill }]}>
            <IconButton icon={RotateCcw} label={FILE_PREVIEW_TEXT.rotateLeft} onPress={() => turn(-1)} chrome="plain" color={colors.foreground} />
            <IconButton icon={RotateCw} label={FILE_PREVIEW_TEXT.rotateRight} onPress={() => turn(1)} chrome="plain" color={colors.foreground} />
            {generation ? (
              <IconButton buttonRef={info.ref} icon={Info} label={FILE_PREVIEW_TEXT.imageInfo} onPress={info.open}
                active={info.anchor !== null} chrome="plain" color={colors.foreground} />
            ) : null}
          </View>
        </Animated.View>
      )}
      {generation ? (
        <AnchoredMenu anchor={info.anchor} title={FILE_PREVIEW_TEXT.imageInfo} onDismiss={info.close} width={Math.min(width - 24, 320)}>
          <ImageInfoPanel generation={generation} imageSize={imageSize} ports={generationPorts} />
        </AnchoredMenu>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  spinner: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  bar: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  barInner: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingVertical: 4, borderWidth: StyleSheet.hairlineWidth },
})
