import { useEffect, useState } from 'react'

/**
 * Runs a story's fake native host `install` (which returns its uninstall) and
 * reports once it is in place. Components ask the host from their own mount
 * effects, which run before their parent's, so a story mounts them only after
 * this returns true. A new `install` reinstalls the host and keeps them mounted.
 */
export function useFakeNativeHost(install: () => () => void): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const uninstall = install()
    // eslint-disable-next-line react-hooks/set-state-in-effect -- ready can only follow the install, which has to happen in an effect
    setReady(true)
    return uninstall
  }, [install])
  return ready
}
