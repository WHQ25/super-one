/**
 * The `src/main` root is being split into domain folders (`db/`, …). New files
 * belong in the folder of their domain, so the number of files loose at the root
 * may only shrink. When you move files out, lower the cap to the new count so the
 * ratchet keeps the gain.
 */
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const MAX_ROOT_FILES = 131

it('does not add files to the src/main root', () => {
  const rootFiles = readdirSync(fileURLToPath(new URL('./', import.meta.url)), { withFileTypes: true }).filter((entry) => entry.isFile())
  expect(rootFiles.length).toBeLessThanOrEqual(MAX_ROOT_FILES)
})
