/**
 * Ratchet on harness-id branches in renderer code. Per-harness behavior belongs
 * in the harness's own modules; generic code reads the shared descriptor or the
 * harness registries. Counts per file may only go down.
 *
 * Detection and allowlist handling: `@superone/shared/testing/harness-branch-ratchet`
 * (shared with the mobile and chat-view ratchets).
 *
 * After removing branches, refresh the allowlist:
 *   UPDATE_HARNESS_RATCHET=1 bunx vitest run src/renderer/src/harness-ui/harness-branch-ratchet.test.ts
 * (from apps/desktop). A file whose count rises fails; fix the code instead.
 */
import { fileURLToPath } from 'node:url'
import ts from '@typescript/typescript6'
import { describe, expect, it } from 'vitest'
import { checkHarnessRatchet, countHarnessBranches, harnessBranchCounts } from '@superone/shared/testing/harness-branch-ratchet'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ALLOWLIST_PATH = fileURLToPath(new URL('./ratchet-allowlist.json', import.meta.url))

/** Code that owns one harness may name it. */
const EXEMPT = [
  /^harness-ui\/(claude|codex|acp|opencode|cursor|dsh)\//,
  /^stores\/chat-store\/harness\//,
  /^stores\/chat-store\/slices\/(codex|opencode|acp|cursor)-slice\.ts$/,
]

describe('harness branch ratchet', () => {
  it('counts both comparison orders and case labels, ignoring other literals', () => {
    const probe = [
      "if (h === 'codex') {}",
      "if ('acp-grok' !== h) {}",
      'if (h === `cursor`) {}',
      'const ok = h\n  === "opencode"',
      "switch (h) { case 'dsh': break; case 'other': break }",
      "if (h === 'not-a-harness') {}",
      "// h === 'claude'",
    ].join('\n')
    expect(countHarnessBranches(ts, 'probe.ts', probe)).toBe(5)
  })

  it('never grows a file past its allowed count', () => {
    const { grown, stale } = checkHarnessRatchet(harnessBranchCounts(ts, ROOT, EXEMPT), ALLOWLIST_PATH)
    expect(grown, 'New harness-id branches. Put the behavior in the harness modules or the shared descriptor.').toEqual([])
    expect(stale, 'Branches were removed. Lower the allowlist (UPDATE_HARNESS_RATCHET=1).').toEqual([])
  })
})
