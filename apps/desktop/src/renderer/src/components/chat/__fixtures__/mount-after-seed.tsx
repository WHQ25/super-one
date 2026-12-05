import { useEffect, useState, type ReactNode } from 'react'

/**
 * Story gate for fixtures that seed external stores (or IPC mocks) in their own
 * `useEffect`: renders `children` from the second commit on. Child effects flush
 * before the parent's and the gate's update renders after the whole flush, so the
 * subject first mounts against the seeded state. Re-seeding on a dependency change
 * keeps the subject mounted, as the seeding effect's cleanup restores and re-seeds.
 */
export function MountAfterSeed({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false)
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the extra commit is the point: the subject must mount only after the parent's seeding effect ran
  useEffect(() => setMounted(true), [])
  return mounted ? children : null
}
