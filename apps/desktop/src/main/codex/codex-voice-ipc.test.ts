import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentIpcChannels } from '@superone/shared/agent-types'

const mocks = vi.hoisted(() => ({ handle: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle }, app: { getPath: () => '/user-data' } }))
import { registerCodexVoiceIpc } from './codex-voice-ipc'

const readVoiceSettings = vi.fn()
const writeVoiceSettings = vi.fn()
function handler(channel: string) {
  return mocks.handle.mock.calls.find(([name]) => name === channel)![1] as (...args: unknown[]) => Promise<unknown>
}
beforeEach(() => {
  vi.clearAllMocks()
  registerCodexVoiceIpc({ readVoiceSettings, writeVoiceSettings } as never)
})

describe('Codex voice IPC', () => {
  it('keeps a local project and falls back to user data for global and remote preferences', async () => {
    const read = handler(AgentIpcChannels.CODEX_READ_VOICE_SETTINGS)
    await read({}, '/repo', 'en')
    expect(readVoiceSettings).toHaveBeenLastCalledWith('/repo', 'en')
    await read({}, null, 'en')
    expect(readVoiceSettings).toHaveBeenLastCalledWith('/user-data', 'en')
    await handler(AgentIpcChannels.CODEX_WRITE_VOICE_SETTINGS)({}, null, 'cove')
    expect(writeVoiceSettings).toHaveBeenLastCalledWith('/user-data', 'cove')
  })

  it.each(['zh', 'en', undefined, {}, 'https://example.com'])('normalizes spoken language %s', async (language) => {
    await handler(AgentIpcChannels.CODEX_READ_VOICE_SETTINGS)({}, '/repo', language)
    expect(readVoiceSettings).toHaveBeenCalledWith('/repo', language === 'zh' ? 'zh' : 'en')
  })
})
