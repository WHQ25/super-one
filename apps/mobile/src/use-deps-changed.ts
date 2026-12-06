import { useState } from 'react'

/**
 * Whether `deps` differ (by `Object.is`) from the previous render's, for
 * resetting state while rendering instead of in an effect. The first render
 * reports no change.
 */
export function useDepsChanged(deps: readonly unknown[]): boolean {
  const [previous, setPrevious] = useState(deps)
  const changed = previous.length !== deps.length || previous.some((value, index) => !Object.is(value, deps[index]))
  if (changed) setPrevious(deps)
  return changed
}
