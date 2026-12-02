/**
 * Ratchet on harness-id branches in mobile code. Gate features on
 * `HARNESS_CAPABILITIES` and shared harness data, not on harness ids
 * (apps/mobile/CLAUDE.md). Counts per file may only go down. Detection and
 * allowlist handling: `@superone/shared/testing/harness-branch-ratchet`.
 *
 * After removing branches, refresh the allowlist:
 *   UPDATE_HARNESS_RATCHET=1 bunx vitest run --config vitest.config.ts src/harness-branch-ratchet.test.ts
 * (from apps/mobile). A file whose count rises fails; fix the code instead.
 */
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { checkHarnessRatchet, harnessBranchCounts } from '@superone/shared/testing/harness-branch-ratchet'

const ROOT = fileURLToPath(new URL('.', import.meta.url))
const ALLOWLIST_PATH = fileURLToPath(new URL('./harness-branch-ratchet-allowlist.json', import.meta.url))

it('never grows a mobile file past its allowed harness-branch count', () => {
  const { grown, stale } = checkHarnessRatchet(harnessBranchCounts(ts, ROOT), ALLOWLIST_PATH)
  expect(grown, 'New harness-id branches. Read HARNESS_CAPABILITIES or shared harness data instead.').toEqual([])
  expect(stale, 'Branches were removed. Lower the allowlist (UPDATE_HARNESS_RATCHET=1).').toEqual([])
})
