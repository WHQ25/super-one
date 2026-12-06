import Constants from 'expo-constants'
import { Platform } from 'react-native'
import type { PushOpen, PushPermission, PushPort } from './push-registration'
import { pushOpenOf } from './push-registration'

/**
 * `expo-notifications` behind `PushPort`, required on first use so startup does
 * not pay for it. Adding the module is a native change: a dev-client or store
 * build is needed before pushes arrive (docs/agent-reference/native-builds.md).
 */
type Notifications = typeof import('expo-notifications')
let loaded: Promise<Notifications> | null = null

function notifications(): Promise<Notifications> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy: expo-notifications loads on first use so startup does not pay for it
  loaded ??= Promise.resolve(require('expo-notifications') as Notifications).then(async (module) => {
    module.setNotificationHandler({
      handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
    })
    // Android 8+ shows nothing without a channel; a bot asking for the user is urgent.
    if (Platform.OS === 'android') {
      await module.setNotificationChannelAsync('default', { name: 'Bots', importance: module.AndroidImportance.HIGH })
    }
    return module
  })
  return loaded
}

function permissionOf(status: { granted: boolean; canAskAgain?: boolean; status?: string }): PushPermission {
  if (status.granted) return 'granted'
  return status.status === 'undetermined' && status.canAskAgain !== false ? 'undetermined' : 'denied'
}

export const expoPushPort: PushPort = {
  permission: async () => permissionOf(await (await notifications()).getPermissionsAsync()),
  requestPermission: async () => permissionOf(await (await notifications()).requestPermissionsAsync()),
  token: async () => {
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId
    if (!projectId) return null
    const result = await (await notifications()).getExpoPushTokenAsync({ projectId })
    return result.data || null
  },
}

/**
 * Taps on a push, including the one that launched the app. Returns the
 * unsubscribe.
 */
export function onPushOpened(listener: (open: PushOpen) => void): () => void {
  let stopped = false
  let remove: (() => void) | null = null
  void notifications().then(async (module) => {
    if (stopped) return
    const launch = pushOpenOf((await module.getLastNotificationResponseAsync())?.notification.request.content.data)
    if (launch && !stopped) {
      listener(launch)
      await module.clearLastNotificationResponseAsync()
    }
    if (stopped) return
    const subscription = module.addNotificationResponseReceivedListener((response) => {
      const open = pushOpenOf(response.notification.request.content.data)
      if (open) listener(open)
    })
    remove = () => subscription.remove()
  }).catch(() => {})
  return () => {
    stopped = true
    remove?.()
  }
}
