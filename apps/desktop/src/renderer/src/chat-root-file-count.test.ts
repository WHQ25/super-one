/**
 * `components/chat` is being split into domain folders (`tool-blocks/`, `composer/`, …).
 * New chat files belong in the folder of their domain, so the number of files
 * loose at the chat root may only shrink. When you move files out, lower
 * `MAX_ROOT_FILES` to the new count so the ratchet keeps the gain.
 */
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const CHAT_DIR = fileURLToPath(new URL('./components/chat/', import.meta.url))
const MAX_ROOT_FILES = 348

it('does not add files to the components/chat root', () => {
  const rootFiles = readdirSync(CHAT_DIR, { withFileTypes: true }).filter((entry) => entry.isFile())
  expect(rootFiles.length).toBeLessThanOrEqual(MAX_ROOT_FILES)
})
