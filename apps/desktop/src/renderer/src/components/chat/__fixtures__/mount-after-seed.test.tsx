/** @vitest-environment jsdom */

import { useEffect } from 'react'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { MountAfterSeed } from './mount-after-seed'

it('mounts its children only after the parent effect seeded external state', () => {
  const store = { value: 'unseeded' }
  const firstRenders: string[] = []
  function Subject() {
    firstRenders.push(store.value)
    return <span>{store.value}</span>
  }
  function Fixture({ seed }: { seed: string }) {
    useEffect(() => {
      store.value = seed
      return () => { store.value = 'unseeded' }
    }, [seed])
    return <MountAfterSeed><Subject /></MountAfterSeed>
  }

  const view = render(<Fixture seed="first" />)
  expect(firstRenders[0]).toBe('first')
  expect(screen.getByText('first')).toBeTruthy()

  view.rerender(<Fixture seed="second" />)
  // Re-seeding keeps the subject mounted rather than gating it again.
  expect(firstRenders).not.toContain('unseeded')
})
