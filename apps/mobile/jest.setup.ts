import { jest } from '@jest/globals'

/** MMKV is a Nitro native module with no JS fallback; component tests never
 * exercise persistence, so a memory stub keeps imports resolvable. */
jest.mock('react-native-mmkv', () => {
  const store = new Map<string, string>()
  return {
    MMKV: class {
      getString(key: string) { return store.get(key) }
      set(key: string, value: string) { store.set(key, value) }
      delete(key: string) { store.delete(key) }
      getAllKeys() { return [...store.keys()] }
    },
  }
})

/**
 * Skia and Reanimated both reach tests that mount the composer or the
 * workspace list: Skia ships ESM that jest's CommonJS runtime cannot load, and
 * Reanimated's worklets need a native runtime no test has. The canvas is one
 * particle effect; layout animations become plain Views. Both are stubbed
 * rather than transformed, which would cost every suite for a native runtime
 * no assertion can exercise.
 */
jest.mock('@shopify/react-native-skia', () => ({
  BlendMode: {},
  Canvas: () => null,
  LinearGradient: () => null,
  Picture: () => null,
  Rect: () => null,
  vec: (x: number, y: number) => ({ x, y }),
  Skia: {
    PictureRecorder: class {},
    PathBuilder: { Make: () => ({ moveTo() { return this }, lineTo() { return this }, close() { return this }, build() { return this } }) },
  },
  useClock: () => ({ value: 0 }),
}))

jest.mock('react-native-reanimated', () => {
  const chain = () => {
    const api: Record<string, () => unknown> = {}
    const self = () => api
    for (const key of ['delay', 'duration', 'easing', 'withInitialValues', 'reduceMotion', 'build']) {
      api[key] = self
    }
    return api
  }
  return {
    __esModule: true,
    default: { View: 'View', Text: 'Text', createAnimatedComponent: (component: unknown) => component },
    useDerivedValue: (fn: () => unknown) => ({ value: fn() }),
    useSharedValue: (initial: unknown) => ({ value: initial }),
    useAnimatedStyle: (fn: () => unknown) => fn(),
    withTiming: (to: unknown) => to,
    withDelay: (_delay: unknown, animation: unknown) => animation,
    Easing: { bezier: () => (t: number) => t },
    FadeInDown: chain(),
    FadeOut: chain(),
    LinearTransition: chain(),
    ReduceMotion: { System: 'system', Always: 'always', Never: 'never' },
  }
})

/**
 * The native player has no host-component stand-in. The mock keeps the shape
 * the video body reads — a player whose `status` a test can seed through the
 * source or change through `emit`, and a view that renders as a plain `View`
 * carrying the props.
 */
jest.mock('expo-video', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories are hoisted above imports, so they require modules lazily
  const React = require('react')
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories are hoisted above imports, so they require modules lazily
  const { View } = require('react-native')
  const players = new Map<string, { status: string; loop: boolean; play: jest.Mock; addListener: jest.Mock<(mockEvent: string, mockListener: (mockPayload: unknown) => void) => { remove: () => boolean }>; removeListener: jest.Mock; emit: (mockEvent: string, mockPayload: unknown) => void }>()
  return {
    useVideoPlayer: (source: string, setup?: (player: unknown) => void) => {
      let player = players.get(source)
      if (!player) {
        const listeners = new Map<string, Set<(mockPayload: unknown) => void>>()
        player = {
          status: source.includes('missing') ? 'error' : 'readyToPlay',
          loop: true,
          play: jest.fn(),
          addListener: jest.fn((event: string, listener: (mockPayload: unknown) => void) => {
            const set = listeners.get(event) ?? new Set<(mockPayload: unknown) => void>()
            set.add(listener)
            listeners.set(event, set)
            return { remove: () => set.delete(listener) }
          }),
          removeListener: jest.fn(),
          emit: (event: string, payload: unknown) => listeners.get(event)?.forEach(listener => listener(payload)),
        }
        players.set(source, player)
        setup?.(player)
      }
      return player
    },
    VideoView: (props: object) => React.createElement(View, { testID: 'video-view', ...props }),
  }
})

/** The title's temporary WebView is driven through its native message callbacks
 * in component tests; its actual CSS/JS is exercised in browser integration tests. */
jest.mock('react-native-webview', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories are hoisted above imports, so they require modules lazily
  const React = require('react')
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories are hoisted above imports, so they require modules lazily
  const { View } = require('react-native')
  return { WebView: React.forwardRef((props: object, ref: unknown) => {
    React.useImperativeHandle(ref, () => ({ injectJavaScript: jest.fn() }))
    return React.createElement(View, props)
  }) }
})
