import { describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  createCursorRuntime: vi.fn(),
}))

vi.mock('./cursor-runtime', () => runtime)

import { runCursorSdkTurn } from './run-sdk-turn'

describe('runCursorSdkTurn', () => {
  it('rejects /compact before a runtime exists', async () => {
    await expect(runCursorSdkTurn({
      apiKey: 'k',
      cwd: '/work',
      userDataRoot: '/data',
      prompt: '  /compact  ',
      onInputAccepted: () => { throw new Error('accepted') },
    })).rejects.toThrow(/one-shot sessions cannot compact/)
    expect(runtime.createCursorRuntime).not.toHaveBeenCalled()
  })

  it('opens the runtime with the session append for its host context', async () => {
    runtime.createCursorRuntime.mockRejectedValueOnce(new Error('stop here'))
    await expect(runCursorSdkTurn({
      apiKey: 'k', cwd: '/work', userDataRoot: '/data', prompt: 'go', systemPromptAppend: 'Parent: desktop session d1.',
    })).rejects.toThrow('stop here')
    expect(runtime.createCursorRuntime).toHaveBeenCalledWith(expect.objectContaining({ systemPromptAppend: 'Parent: desktop session d1.' }))
  })
})
