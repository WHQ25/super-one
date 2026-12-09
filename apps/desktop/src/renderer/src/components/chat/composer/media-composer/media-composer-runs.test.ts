/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useComposerStacks } from '../composer-slot/composer-stack'
import { holdMediaRun, runMediaGeneration, useMediaRuns } from './media-composer-runs'

const mediaCancel = vi.fn().mockResolvedValue(undefined)
const request = { projectPath: '/proj', sessionId: 's1', requestId: 'r1', kind: 'image' as const, providerId: 'p', model: 'm', prompt: 'cat', references: [] }

afterEach(() => {
  useMediaRuns.setState({ runs: {} })
  vi.clearAllMocks()
})

describe('a media run held outside the composer slot', () => {
  it('survives composer stack changes until released, and the release cancels it', async () => {
    Object.assign(window, { environment: { mediaGenerate: () => new Promise(() => {}), mediaCancel } })
    const release = holdMediaRun('editor')
    void runMediaGeneration('editor', request)
    void runMediaGeneration('slot-gone', { ...request, requestId: 'r2' })

    // Any stack change drops runs the slot does not know about, except the held one.
    useComposerStacks.setState({ sessions: {} })
    expect(useMediaRuns.getState().runs.editor?.requestId).toBe('r1')
    expect(useMediaRuns.getState().runs['slot-gone']).toBeUndefined()

    release()
    expect(mediaCancel).toHaveBeenCalledWith('r1')
    expect(useMediaRuns.getState().runs.editor).toBeUndefined()
  })
})
