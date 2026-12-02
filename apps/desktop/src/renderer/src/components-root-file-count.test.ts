/**
 * `components/` and `components/chat` were split into domain folders (`settings/`,
 * `usage/`, `shell/`, `chat/tool-blocks/`, `chat/composer/`, …). New files belong in
 * the folder of their domain, so the number of files loose at each root may only
 * shrink. When you move files out, lower that root's cap to the new count so the
 * ratchet keeps the gain.
 */
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const MAX_ROOT_FILES: Record<string, number> = {
  'components/': 23,
  'components/chat/': 58,
}

it.each(Object.entries(MAX_ROOT_FILES))('does not add files to the %s root', (dir, max) => {
  const rootFiles = readdirSync(fileURLToPath(new URL(`./${dir}`, import.meta.url)), { withFileTypes: true }).filter((entry) => entry.isFile())
  expect(rootFiles.length).toBeLessThanOrEqual(max)
})
