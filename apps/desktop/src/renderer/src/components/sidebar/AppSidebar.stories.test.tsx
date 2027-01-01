/** @vitest-environment jsdom */
import { afterEach, it, vi } from 'vitest'
import { composeStories } from '@storybook/react-vite'

afterEach(() => vi.unstubAllGlobals())

it('shows a shared server and its project alongside the desktop in the Mesh sidebar', async () => {
  // Let the Storybook IPC proxies install before the sidebar imports its stores.
  for (const key of ['agent', 'environment', 'app', 'miniapp', 'terminal', 'electron']) vi.stubGlobal(key, undefined)
  const stories = await import('./AppSidebar.stories')
  await composeStories(stories).SharedMeshServer.run()
}, 30_000)
