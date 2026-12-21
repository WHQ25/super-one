/** @vitest-environment jsdom */
import { render } from '@testing-library/react'
import { beforeEach, expect, it } from 'vitest'
import type { MiniAppEntry } from '@superone/shared/miniapp-types'
import { useMiniAppStore } from '@/stores/miniapp'
import { MiniAppIcon } from './MiniAppIcon'

const devApp: MiniAppEntry = {
  id: 'hello',
  installDir: '/install/hello',
  distDir: '/src/hello',
  manifest: {
    appId: 'hello',
    name: 'Hello',
    main: 'node.js',
    logo: 'logo.png',
    isDev: true,
  },
}

const prodApp: MiniAppEntry = {
  id: 'notes',
  installDir: '/install/notes',
  manifest: {
    appId: 'notes',
    name: 'Notes',
    main: 'node.js',
    logo: 'icon.png',
  },
}

beforeEach(() => {
  useMiniAppStore.setState({ apps: [], originHosts: {}, _iconRev: 0 })
})

it('uses the registered scoped originHost for mini-app logo URLs', () => {
  useMiniAppStore.setState({
    apps: [prodApp, devApp],
    originHosts: {
      notes: 'notes.0123456789abcdef',
      hello: 'hello.fedcba9876543210',
    },
    _iconRev: 3,
  })

  const prod = render(<MiniAppIcon appId="notes" />)
  expect(prod.container.querySelector('img')?.getAttribute('src')).toBe(
    'superone-app://notes.0123456789abcdef/icon.png',
  )

  const dev = render(<MiniAppIcon appId="hello" />)
  expect(dev.container.querySelector('img')?.getAttribute('src')).toBe(
    'superone-app://hello.fedcba9876543210/logo.png?v=3',
  )
})

it('falls back to default icon when originHost is missing', () => {
  useMiniAppStore.setState({
    apps: [devApp],
    originHosts: {},
  })

  const { container } = render(<MiniAppIcon appId="hello" />)
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('svg')).not.toBeNull()
})
