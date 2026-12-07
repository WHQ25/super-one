/** @vitest-environment jsdom */

import { cleanup, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { meshDevicesEn } from '@superone/shared/i18n/mesh-devices'
import { MeshDevicesScreen } from './MeshDevicesScreen'
import stories, { ActivityLog, DictationUnavailable, GrantsMany, RosterEmpty } from './MeshDevicesScreen.stories'

describe('MeshDevicesScreen stories', () => {
  it('renders the production screen for an empty roster, many grants, and an unavailable dictation provider', () => {
    expect(stories.component).toBe(MeshDevicesScreen)
    const Screen = stories.component ?? MeshDevicesScreen
    render(<Screen copy={meshDevicesEn} {...stories.args} {...RosterEmpty.args} />)
    expect(screen.getByText('No devices in this mesh.')).toBeTruthy()
    cleanup()

    render(<Screen copy={meshDevicesEn} {...stories.args} {...GrantsMany.args} />)
    expect(screen.getByText('Phone')).toBeTruthy()
    expect(screen.getByText('Travel')).toBeTruthy()
    cleanup()

    render(<Screen copy={meshDevicesEn} {...stories.args} {...DictationUnavailable.args} />)
    expect(screen.getByText('Dictation')).toBeTruthy()
    expect(screen.getByText(/Unavailable/)).toBeTruthy()
  })

  it('tells the chain this device checked apart from the chain the caller reported', () => {
    const Screen = stories.component ?? MeshDevicesScreen
    render(<Screen copy={meshDevicesEn} {...stories.args} {...ActivityLog.args} />)
    expect(screen.getByText('Called by Studio. Reported chain: Phone.')).toBeTruthy()
    expect(screen.getByText('Called by Build Node. Verified chain: Studio → Laptop. Reported chain: Phone.')).toBeTruthy()
    expect(screen.getByText('Called by Laptop. Verified chain: Studio.')).toBeTruthy()
    // Served on its own grant, with nothing reported: only the caller is named.
    expect(screen.getByText('Called by Phone.')).toBeTruthy()
    cleanup()
  })
})
