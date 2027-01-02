/** @vitest-environment jsdom */

import { describe, it, vi } from 'vitest'
import { composeStories } from '@storybook/react-vite'
import * as stories from './PersonalMesh.stories'

// The test setup's stand-ins for these would keep the story's own IPC mocks from being installed.
vi.hoisted(() => {
  for (const name of ['app', 'environment', 'agent']) Reflect.deleteProperty(window, name)
})
vi.mock('../settings/MobileAppDownloadSection', () => ({ MobileAppDownloadSection: () => null }))

describe('PersonalMesh stories', () => {
  // Each story's play function is its assertion: the drawer, the roles offered, and switching meshes.
  for (const [name, Story] of Object.entries(composeStories(stories))) {
    it(`plays ${name}`, async () => {
      await Story.run()
    })
  }
})
