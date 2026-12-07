/** @vitest-environment jsdom */

import { afterEach, describe, it } from 'vitest'
import { cleanup } from '@testing-library/react'
import { composeStories } from '@storybook/react-vite'
import * as stories from './MeshGrantsEditor.stories'

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('MeshGrantsEditor stories', () => {
  // Each story's play function is its assertion: what is offered, the path shown, and what a switch writes.
  for (const [name, Story] of Object.entries(composeStories(stories))) {
    it(`plays ${name}`, async () => {
      await Story.run()
    })
  }
})
