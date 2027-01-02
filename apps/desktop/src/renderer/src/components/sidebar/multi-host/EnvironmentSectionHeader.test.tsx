/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { EnvironmentRowActions, EnvironmentSectionHeader } from './EnvironmentSectionHeader'

describe('environment header row', () => {
  it('highlights on hover at the same height and inset as a project row', () => {
    render(
      <EnvironmentSectionHeader
        label="This Mac"
        kind="local"
        connection="connected"
        expanded
        projectsStatus="ready"
        projectsError={null}
        onToggle={() => {}}
      />,
    )
    const row = screen.getByText('This Mac').closest('.group')
    const header = row?.parentElement
    expect(header?.getAttribute('data-slot')).toBe('environment-section-header')
    expect(header?.className ?? '').not.toContain('sticky')
    expect(header?.className ?? '').not.toContain('bg-')
    expect(row?.className).toContain('hover:bg-sidebar-hover')
    expect(row?.className).toContain('data-[sidebar-hover-open=true]:bg-sidebar-hover')
    expect(row?.className).toContain('h-9')
    expect(row?.className).toContain('px-1.5')
    const glyph = document.querySelector('.lucide-monitor')
    const chevron = document.querySelector('.lucide-chevron-right')
    expect(glyph?.getAttribute('class')).toContain('size-full')
    expect(chevron?.getAttribute('class')).toContain('size-full')
    expect(glyph?.parentElement).toBe(chevron?.parentElement)
    expect(glyph?.parentElement?.className).toContain('grid')
    expect(glyph?.parentElement?.className).toContain('size-4')
  })
})

describe('disconnected environment header', () => {
  it('keeps cloud-off, offers only Connect, and does not expand', () => {
    const onToggle = vi.fn()
    render(
      <EnvironmentSectionHeader
        label="build-box"
        kind="cli-node"
        connection="offline"
        expanded
        projectsStatus="error"
        projectsError="socket closed"
        onToggle={onToggle}
        onRefresh={() => {}}
        onToggleConnection={() => {}}
        onAddProject={() => {}}
      />,
    )
    expect(document.querySelector('.lucide-unplug')).toBeNull()
    expect(document.querySelector('.lucide-cloud-off')?.getAttribute('class')).toContain('text-error')
    expect(document.querySelector('.lucide-chevron-right')?.getAttribute('class')).toContain('!hidden')
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add Project' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Sort Projects', hidden: true })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    const actions = document.querySelector('[data-slot="environment-row-actions"]')
    expect(actions?.getAttribute('class')).toContain('opacity-0')
    expect(actions?.getAttribute('class')).toContain('invisible')
    expect(actions?.getAttribute('class')).toContain('group-hover:opacity-100')
    const connect = screen.getByRole('button', { name: 'Connect', hidden: true })
    expect(connect).toBeInTheDocument()
    expect(connect.closest('[data-slot="tooltip-trigger"]')).toBeNull()
    expect(screen.getByText('build-box').closest('button')).toBeNull()
    fireEvent.click(screen.getByText('build-box'))
    expect(onToggle).not.toHaveBeenCalled()
  })
})

describe('unreachable environment header', () => {
  const projectsError = "Error invoking remote method 'environment:listProjects': Error: not connected"

  it('hides the socket error and keeps only disconnect', () => {
    const onToggle = vi.fn()
    render(
      <EnvironmentSectionHeader
        label="VensenA"
        kind="cli-node"
        connection="connected"
        expanded
        projectsStatus="error"
        projectsError={projectsError}
        onToggle={onToggle}
        onRefresh={() => {}}
        onToggleConnection={() => {}}
        onAddProject={() => {}}
        cardOpen
      />,
    )
    expect(document.querySelector('.lucide-cloud-off')?.getAttribute('class')).toContain('text-error')
    expect(document.querySelector('.lucide-cloud')).toBeNull()
    expect(screen.queryByText(/listProjects/)).toBeNull()
    expect(screen.queryByText(/not connected/i)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add Project', hidden: true })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Sort Projects', hidden: true })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Refresh', hidden: true })).toBeNull()
    expect(screen.getByRole('button', { name: 'Disconnect', hidden: true })).toBeInTheDocument()
    expect(screen.getByText('Node · Offline')).toBeInTheDocument()
    const header = document.querySelector('[data-slot="environment-section-header"]')
    const name = header?.querySelector('.truncate')
    expect(name?.textContent).toBe('VensenA')
    expect(name?.closest('button')).toBeNull()
    fireEvent.click(name!)
    expect(onToggle).not.toHaveBeenCalled()
  })

  it('still shows a catalog error that is not a dead socket', () => {
    render(
      <EnvironmentSectionHeader
        label="build"
        kind="cli-node"
        connection="connected"
        expanded
        projectsStatus="error"
        projectsError="socket closed while listing /srv/projects"
        onToggle={() => {}}
        onRefresh={() => {}}
        onAddProject={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.getByText('socket closed while listing /srv/projects')).toBeInTheDocument()
    expect(document.querySelector('.lucide-cloud-off')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add Project', hidden: true })).toBeInTheDocument()
  })
})

describe('environment upgrade', () => {
  it('replaces the leading icon with loading bars and keeps connect hidden after the socket drops', () => {
    const { rerender } = render(
      <EnvironmentSectionHeader
        label="vps"
        kind="cli-node"
        connection="needs-upgrade"
        expanded
        projectsStatus="ready"
        projectsError={null}
        onToggle={() => {}}
        onRefresh={() => {}}
        onToggleConnection={() => {}}
        onAddProject={() => {}}
        upgradingLabel="Upgrading vps from SuperOne CLI 0.76.0-alpha.2 to 0.76.0-alpha.3…"
        cardOpen
      />,
    )
    const header = document.querySelector('[data-slot="environment-section-header"]')
    const spinner = header?.querySelector('[data-slot="environment-upgrading"]')
    expect(spinner?.querySelectorAll('.environment-upgrading-bar')).toHaveLength(12)
    expect(spinner?.getAttribute('aria-label')).toContain('0.76.0-alpha.3')
    expect(header?.querySelector('.lucide-cloud')).toBeNull()
    expect(header?.querySelector('.lucide-cloud-off')).toBeNull()
    expect(header?.querySelector('.lucide-triangle-alert')).toBeNull()
    expect(header?.querySelector('.lucide-chevron-right')?.getAttribute('class')).toContain('!hidden')
    expect(screen.queryByRole('button', { name: 'Connect', hidden: true })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
    expect(screen.getByText('Node · Upgrading')).toBeInTheDocument()
    expect(header?.className).not.toContain('opacity-70')

    rerender(
      <EnvironmentSectionHeader
        label="vps"
        kind="cli-node"
        connection="offline"
        expanded
        projectsStatus="idle"
        projectsError={null}
        onToggle={() => {}}
        onToggleConnection={() => {}}
        upgradingLabel="Upgrading vps from SuperOne CLI 0.76.0-alpha.2 to 0.76.0-alpha.3…"
      />,
    )
    const dropped = document.querySelector('[data-slot="environment-section-header"]')
    expect(dropped?.querySelector('[data-slot="environment-upgrading"]')).not.toBeNull()
    expect(dropped?.querySelector('.lucide-cloud')).toBeNull()
    expect(dropped?.querySelector('.lucide-cloud-off')).toBeNull()
    expect(dropped?.className).not.toContain('opacity-70')
    expect(screen.queryByRole('button', { name: 'Connect', hidden: true })).toBeNull()
  })
})

describe('environment hover card', () => {
  it('shows the environment and opens settings from the pencil', () => {
    const onRename = vi.fn(async () => {})
    render(
      <EnvironmentSectionHeader
        label="dev-server"
        kind="cli-node"
        connection="connected"
        path="lan"
        expanded
        projectsStatus="ready"
        projectsError={null}
        onToggle={() => {}}
        projectCount={3}
        cardOpen
        onRename={onRename}
        details={{
          machineOs: 'macOS 26.0',
          platform: { os: 'darwin', arch: 'arm64' },
          memory: {
            totalBytes: 64 * 1024 ** 3,
            freeBytes: 64 * 1024 ** 3 - Math.round(18.4 * 1024 ** 3),
          },
          cpu: { percent: 23, model: 'Apple M3 Max' },
        }}
      />,
    )
    expect(screen.getByText('Node · Connected')).toBeInTheDocument()
    expect(screen.queryByText('LAN')).toBeNull()
    expect(screen.getByText('3 Projects')).toBeInTheDocument()
    expect(screen.getByText('macOS 26.0')).toBeInTheDocument()
    expect(screen.getByText('45.6GB Free')).toBeInTheDocument()
    expect(screen.getByText('Apple M3 Max · 23%')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Environment Settings' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Display Name' })).toHaveValue('dev-server')
  })
})

describe('environment focus entry', () => {
  it('focuses on double click and ignores a double click on the actions', () => {
    const onEnterFocus = vi.fn()
    const onToggle = vi.fn()
    const { rerender } = render(
      <EnvironmentSectionHeader
        label="This Mac"
        kind="local"
        connection="connected"
        expanded
        projectsStatus="ready"
        projectsError={null}
        onToggle={onToggle}
        onEnterFocus={onEnterFocus}
        onAddProject={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'This Mac' }))
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(onEnterFocus).not.toHaveBeenCalled()
    fireEvent.doubleClick(screen.getByRole('button', { name: 'This Mac' }))
    expect(onEnterFocus).toHaveBeenCalledTimes(1)
    onEnterFocus.mockClear()
    fireEvent.doubleClick(document.querySelector('[data-slot="environment-row-actions"]')!)
    expect(onEnterFocus).not.toHaveBeenCalled()

    rerender(
      <EnvironmentSectionHeader
        label="build-box"
        kind="cli-node"
        connection="offline"
        expanded
        projectsStatus="error"
        projectsError={null}
        onToggle={onToggle}
        onEnterFocus={onEnterFocus}
      />,
    )
    fireEvent.doubleClick(screen.getByText('build-box'))
    expect(onEnterFocus).toHaveBeenCalledTimes(1)
  })

  it('keeps resident actions visible', () => {
    render(
      <EnvironmentRowActions
        resident
        offline={false}
        remote={false}
        connection="connected"
        connectionBusy={false}
        onSearch={() => {}}
        onAddProject={() => {}}
      />,
    )
    const actions = document.querySelector('[data-slot="environment-row-actions"]')
    expect(actions?.className).not.toContain('opacity-0')
    expect(actions?.className).not.toContain('invisible')
    const search = screen.getByRole('button', { name: 'Search Environment' })
    expect(search).toBeVisible()
    expect(search.closest('[data-slot="tooltip-trigger"]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add Project' }).closest('[data-slot="tooltip-trigger"]')).toBeNull()
  })

  it('shows the corner dot only when collapsed and online', () => {
    const { rerender } = render(
      <EnvironmentSectionHeader
        label="This Mac"
        kind="local"
        connection="connected"
        expanded={false}
        projectsStatus="ready"
        projectsError={null}
        onToggle={() => {}}
        mark="attention"
      />,
    )
    expect(document.querySelector('[data-slot="sidebar-attention-dot"]')).toBeInTheDocument()
    expect(document.querySelector('[data-slot="sidebar-running-dot"]')).toBeNull()

    rerender(
      <EnvironmentSectionHeader
        label="This Mac"
        kind="local"
        connection="connected"
        expanded={false}
        projectsStatus="ready"
        projectsError={null}
        onToggle={() => {}}
        mark="running"
      />,
    )
    expect(document.querySelector('[data-slot="sidebar-running-dot"]')).toBeInTheDocument()
    expect(document.querySelector('[data-slot="sidebar-attention-dot"]')).toBeNull()

    rerender(
      <EnvironmentSectionHeader
        label="This Mac"
        kind="local"
        connection="connected"
        expanded
        projectsStatus="ready"
        projectsError={null}
        onToggle={() => {}}
        mark="attention"
      />,
    )
    expect(document.querySelector('[data-slot="sidebar-attention-dot"]')).toBeNull()
    expect(document.querySelector('[data-slot="sidebar-running-dot"]')).toBeNull()
  })
})
