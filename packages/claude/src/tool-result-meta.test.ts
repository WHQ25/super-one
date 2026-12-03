import { describe, expect, it } from 'vitest'
import recording from './mod-surface/__recordings__/cli-2.1.335-desktop.json'
import { rewrittenToolResultIds } from './tool-result-meta'

describe('rewrittenToolResultIds', () => {
  it('reads the calls a plugin rewrote, as the 2.1.335 CLI marks them', () => {
    const [meta] = recording.toolResultMeta
    expect([...rewrittenToolResultIds({ tool_result_meta: meta })]).toEqual([meta![0]!.id])
  })

  it('ignores screened-only rows and frames without the member', () => {
    expect(rewrittenToolResultIds({ tool_result_meta: [{ id: 'a', screened_by_plugin: true }] }).size).toBe(0)
    expect(rewrittenToolResultIds({}).size).toBe(0)
    expect(rewrittenToolResultIds(null).size).toBe(0)
  })
})
