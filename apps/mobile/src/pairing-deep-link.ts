import { useEffect, useEffectEvent } from 'react'
import { Linking } from 'react-native'
import { isAnyPairingInput } from './pairing-input'

export function usePairingDeepLink(onPair: (url: string) => void | Promise<void>): void {
  const pair = useEffectEvent((url: string) => onPair(url))

  useEffect(() => {
    let active = true
    const openPairingLink = (url: string) => {
      if (isAnyPairingInput(url)) void pair(url)
    }
    const subscription = Linking.addEventListener('url', ({ url }) => openPairingLink(url))
    void Linking.getInitialURL().then((url) => {
      if (active && url) openPairingLink(url)
    })
    return () => {
      active = false
      subscription.remove()
    }
  }, [])
}
