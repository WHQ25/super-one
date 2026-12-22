import { useMemo, useRef, useState } from 'react'
import { Pressable, StyleSheet, View, type TextStyle } from 'react-native'
import { Canvas, Group, LinearGradient, Rect, useClock, vec } from '@shopify/react-native-skia'
import Animated, { Easing, useAnimatedStyle, useDerivedValue, withTiming } from 'react-native-reanimated'
import { Infinity as InfinityIcon } from 'lucide-react-native'
import { CODEX_ULTRA_COLORS, COMPOSER_MODE_SPARKLES } from '@superone/shared/composer-mode'
import type { RemoteEffortOption } from '@superone/shared/agent-types'
import { Text } from './text'
import { useMobileTheme } from '../theme/context'
import { usePanResponder } from './use-pan-responder'
import { useIconMotion } from './use-icon-motion'
import { Sparkle } from './composer-mode-border'
import { effortIndexAt, effortStopOffset } from '../model-picker-state'

const TRACK_HEIGHT = 24
const THUMB = 28
const BUTTON_ACTIVE = 32
const TRACK_MARGIN_DEFAULT = 36
const TRACK_MARGIN_PERSISTENT = 14
const SWITCH_TIMING = { duration: 300, easing: Easing.bezier(0.42, 0, 0.58, 1) }
const MARQUEE_MS = 5000
const SPARKLE_COLOR = 'rgb(246, 238, 255)'
const TRACK_SPARKLES = COMPOSER_MODE_SPARKLES.filter((_, index) => index % 3 !== 2)
const ULTRA_TRACK_COLORS = [...CODEX_ULTRA_COLORS, CODEX_ULTRA_COLORS[0]!]
  .map((color) => `rgb(${color.join(', ')})`)
const PERSISTENT_STATIC_COLORS = ['rgb(109, 40, 217)', 'rgb(124, 58, 237)', 'rgb(162, 28, 175)']
const PERSISTENT_MARQUEE_COLORS = ['rgb(109, 40, 217)', 'rgb(124, 58, 237)', 'rgb(162, 28, 175)', 'rgb(109, 40, 217)']

export function effortGlowStyle(variant: 'ultra' | 'persistent', scheme: 'light' | 'dark'): TextStyle {
  if (variant === 'persistent') {
    const color = scheme === 'dark' ? 'rgb(206, 116, 250)' : 'rgb(154, 44, 214)'
    return {
      color,
      textShadowColor: scheme === 'dark' ? 'rgba(206, 116, 250, 0.5)' : 'rgba(154, 44, 214, 0.5)',
      textShadowOffset: { width: 0, height: 0 },
      textShadowRadius: 6,
    }
  }
  return {
    color: scheme === 'dark' ? 'rgb(167, 139, 250)' : 'rgb(124, 58, 237)',
    textShadowColor: scheme === 'dark' ? 'rgba(167, 139, 250, 0.55)' : 'rgba(139, 92, 246, 0.4)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 6,
  }
}

function EffortTrackFill({ width, height, colors, animate }: {
  width: number; height: number; colors: string[]; animate: boolean
}) {
  const moving = useIconMotion()
  const tileWidth = Math.max(width, 1)
  if (width <= 0) return null
  if (!animate || !moving) {
    return (
      <Canvas pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width, height }}>
        <Rect x={0} y={0} width={width} height={height}>
          <LinearGradient start={vec(0, 0)} end={vec(tileWidth, 0)} colors={colors} />
        </Rect>
      </Canvas>
    )
  }
  return <EffortTrackMarquee width={width} height={height} tileWidth={tileWidth} colors={colors} />
}

function EffortTrackMarquee({ width, height, tileWidth, colors }: {
  width: number; height: number; tileWidth: number; colors: string[]
}) {
  const clock = useClock()
  const shift = useDerivedValue(() => [{ translateX: -(((clock.value / MARQUEE_MS) % 1) * tileWidth) }])
  const positions = useMemo(
    () => TRACK_SPARKLES.map((spot, index) => ({
      ...spot,
      x: ((index + 0.5) * tileWidth) / TRACK_SPARKLES.length,
      y: ((22 + (index * 37) % 56) / 100) * height,
      size: spot.size / 2,
    })),
    [tileWidth, height],
  )
  return (
    <Canvas pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width, height }}>
      <Group transform={shift}>
        {[0, tileWidth].map((offset) => (
          <Group key={offset} transform={[{ translateX: offset }]}>
            <Rect x={0} y={0} width={tileWidth} height={height}>
              <LinearGradient start={vec(0, 0)} end={vec(tileWidth, 0)} colors={colors} />
            </Rect>
            {positions.map((spot, index) => (
              <Sparkle key={index} clock={clock} color={SPARKLE_COLOR}
                x={spot.x} y={spot.y} size={spot.size} period={spot.period} delay={spot.delay} />
            ))}
          </Group>
        ))}
      </Group>
    </Canvas>
  )
}

export function EffortSlider({
  label,
  options,
  value,
  onChange,
  disabled,
  persistentOption,
  regularOption,
  codexUltraTrack,
  labelStyle,
}: {
  label: string
  options: RemoteEffortOption[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  persistentOption?: RemoteEffortOption
  regularOption?: RemoteEffortOption
  codexUltraTrack?: boolean
  labelStyle?: TextStyle
}) {
  const { tokens: { colors, scheme } } = useMobileTheme()
  const [width, setWidth] = useState(0)
  const persistentSelected = Boolean(persistentOption && value === persistentOption.value)
  const sliderValue = persistentSelected ? regularOption?.value : value
  const index = Math.max(0, options.findIndex((option) => option.value === sliderValue))
  const selected = persistentSelected ? persistentOption : options[index]
  const ultraSelected = Boolean(codexUltraTrack && selected?.value === 'ultra')
  const last = options.length - 1
  const canDrag = !disabled && !persistentSelected && last > 0
  const stop = (position: number) => effortStopOffset(position, options.length, width, THUMB)
  const fillWidth = stop(index)
  const seek = (x: number) => {
    if (!canDrag) return
    const next = options[effortIndexAt(x, options.length, width, THUMB)]
    if (next && next.value !== value) onChange(next.value)
  }
  const origin = useRef(0)
  const responder = usePanResponder({
    onStartShouldSetPanResponder: () => canDrag,
    onMoveShouldSetPanResponder: () => canDrag,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (event) => {
      origin.current = event.nativeEvent.locationX
      seek(origin.current)
    },
    onPanResponderMove: (_event, gesture) => seek(origin.current + gesture.dx),
  })
  const step = (delta: number) => {
    if (persistentSelected) return
    const next = options[Math.min(Math.max(index + delta, 0), last)]
    if (next && next.value !== value) onChange(next.value)
  }

  const trackMarginStyle = useAnimatedStyle(() => ({
    marginRight: persistentOption
      ? withTiming(persistentSelected ? TRACK_MARGIN_PERSISTENT : TRACK_MARGIN_DEFAULT, SWITCH_TIMING)
      : 0,
  }))
  const regularOpacityStyle = useAnimatedStyle(() => ({
    opacity: withTiming(persistentSelected ? 0 : 1, SWITCH_TIMING),
  }))
  const persistentOpacityStyle = useAnimatedStyle(() => ({
    opacity: withTiming(persistentSelected ? 1 : 0, SWITCH_TIMING),
  }))

  if (options.length === 0 && !persistentOption) return null
  if (options.length < 2 && !persistentOption) return null

  const valueColorStyle = persistentSelected
    ? effortGlowStyle('persistent', scheme)
    : ultraSelected
      ? effortGlowStyle('ultra', scheme)
      : labelStyle

  const persistentDisabled = Boolean(disabled || (persistentSelected && !regularOption))

  return (
    <View style={{ paddingHorizontal: 8, paddingTop: 6, paddingBottom: 8 }}>
      <View style={{ marginBottom: 8, gap: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={{ fontSize: 12, color: colors.mutedForeground }}>{label}</Text>
          <Text style={[{ fontSize: 12, fontWeight: '600', color: colors.primary }, valueColorStyle]}>
            {selected?.label ?? label}
          </Text>
        </View>
        {selected?.description ? (
          <Text style={{ fontSize: 12, lineHeight: 16, color: colors.mutedForeground }}>{selected.description}</Text>
        ) : null}
      </View>

      <View style={{ position: 'relative', height: THUMB, justifyContent: 'center', opacity: disabled ? 0.45 : 1 }}>
        <Animated.View
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          style={[{ position: 'relative', height: TRACK_HEIGHT, justifyContent: 'center' }, trackMarginStyle]}
        >
          {options.length > 0 ? (
            <Animated.View
              pointerEvents={persistentSelected ? 'none' : 'auto'}
              accessible={!persistentSelected && last > 0}
              accessibilityRole="adjustable"
              accessibilityLabel={label}
              accessibilityState={{ disabled: Boolean(disabled || persistentSelected) }}
              accessibilityValue={{ min: 0, max: Math.max(0, last), now: index, text: options[index]?.label }}
              accessibilityActions={last > 0 ? [{ name: 'increment' }, { name: 'decrement' }] : undefined}
              onAccessibilityAction={(event) => {
                if (event.nativeEvent.actionName === 'increment') step(1)
                if (event.nativeEvent.actionName === 'decrement') step(-1)
              }}
              {...(last > 0 ? responder.panHandlers : {})}
              style={[StyleSheet.absoluteFill, { justifyContent: 'center' }, regularOpacityStyle]}
            >
              <View style={{ height: TRACK_HEIGHT, borderRadius: TRACK_HEIGHT / 2, backgroundColor: colors.muted, overflow: 'hidden' }}>
                <View style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: 0,
                  width: fillWidth,
                  backgroundColor: ultraSelected ? undefined : colors.primary,
                  overflow: 'hidden',
                }}>
                  {ultraSelected ? (
                    <EffortTrackFill width={fillWidth} height={TRACK_HEIGHT} colors={ULTRA_TRACK_COLORS} animate />
                  ) : null}
                </View>
              </View>
              {options.map((option, position) => (
                <View
                  key={option.value}
                  pointerEvents="none"
                  style={{
                    position: 'absolute',
                    width: 6,
                    height: 6,
                    borderRadius: 3,
                    marginLeft: -3,
                    left: stop(position),
                    backgroundColor: position < index ? colors.primaryForeground : colors.mutedForeground,
                    opacity: position < index ? 0.5 : 0.4,
                  }}
                />
              ))}
              <View
                pointerEvents="none"
                style={{
                  position: 'absolute',
                  width: THUMB,
                  height: THUMB,
                  borderRadius: THUMB / 2,
                  left: stop(index) - THUMB / 2,
                  backgroundColor: '#ffffff',
                  borderWidth: 1,
                  borderColor: 'rgba(0,0,0,0.1)',
                  shadowColor: '#000000',
                  shadowOpacity: 0.18,
                  shadowRadius: 4,
                  shadowOffset: { width: 0, height: 2 },
                  elevation: 3,
                }}
              />
            </Animated.View>
          ) : null}

          {persistentOption ? (
            <Animated.View
              pointerEvents="none"
              style={[
                StyleSheet.absoluteFill,
                { borderRadius: TRACK_HEIGHT / 2, overflow: 'hidden' },
                persistentOpacityStyle,
              ]}
            >
              <EffortTrackFill
                width={width}
                height={TRACK_HEIGHT}
                colors={persistentSelected ? PERSISTENT_MARQUEE_COLORS : PERSISTENT_STATIC_COLORS}
                animate={persistentSelected}
              />
            </Animated.View>
          ) : null}

          {persistentSelected && regularOption ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={regularOption.label}
              disabled={disabled}
              onPress={() => onChange(regularOption.value)}
              style={[StyleSheet.absoluteFill, { borderRadius: TRACK_HEIGHT / 2 }]}
            />
          ) : null}
        </Animated.View>

        {persistentOption ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={persistentOption.label}
            accessibilityState={{ checked: persistentSelected, disabled: persistentDisabled }}
            disabled={persistentDisabled}
            hitSlop={6}
            onPress={() => {
              const next = persistentSelected ? regularOption?.value : persistentOption.value
              if (next) onChange(next)
            }}
            style={({ pressed }) => {
              const size = pressed && !persistentDisabled ? BUTTON_ACTIVE : THUMB
              const offset = pressed && !persistentDisabled ? -2 : 0
              return {
                position: 'absolute',
                right: offset,
                top: (THUMB - size) / 2,
                width: size,
                height: size,
                borderRadius: size / 2,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: '#ffffff',
                borderWidth: 1,
                borderColor: 'rgba(0,0,0,0.1)',
                shadowColor: '#000000',
                shadowOpacity: 0.18,
                shadowRadius: 4,
                shadowOffset: { width: 0, height: 2 },
                elevation: 3,
              }
            }}
          >
            <InfinityIcon size={16} color={persistentSelected ? '#5b21b6' : '#52525b'} />
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}
