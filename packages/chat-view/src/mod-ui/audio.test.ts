import { describe, expect, it, vi } from 'vitest'
import type { ModAudioFrame } from '@superone/shared/mod-ui'
import { ModAudioPlayer, type ModAudioOutput } from './audio'

const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes))

function setup(now = () => 0) {
  const played: Array<{ bytes: number[]; gain: number; loop: boolean; stop: ReturnType<typeof vi.fn> }> = []
  const output: ModAudioOutput = {
    play: async (bytes, options) => {
      const stop = vi.fn()
      played.push({ bytes: [...bytes], ...options, stop })
      return { stop }
    },
  }
  const fetchClip = vi.fn(async (_clipId: string) => ({}))
  const onError = vi.fn()
  const player = new ModAudioPlayer({ output, fetchClip, now, onError })
  return { player, played, fetchClip, onError }
}

const start = (over: Partial<Extract<ModAudioFrame, { op: 'start' }>> = {}): ModAudioFrame => ({
  op: 'start', playId: 'p1', plugin: 'probe', clipId: 'c1', hash: 'h', bytes: 5, durationMs: 1000, loop: false, gain: 0.5, ...over,
})
const piece = (index: number, of: number, data: number[], clipId = 'c1'): ModAudioFrame => ({ op: 'piece', clipId, index, of, data: b64(data) })

describe('ModAudioPlayer', () => {
  it('asks once for a clip it lacks, assembles its pieces in order and plays it', async () => {
    const { player, played, fetchClip } = setup()
    player.handle(start())
    player.handle(start({ playId: 'p2' }))
    expect(fetchClip).toHaveBeenCalledExactlyOnceWith('c1')
    player.handle(piece(1, 2, [4, 5]))
    player.handle(piece(0, 2, [1, 2, 3]))
    await vi.waitFor(() => expect(played).toHaveLength(2))
    expect(played[0]).toMatchObject({ bytes: [1, 2, 3, 4, 5], gain: 0.5, loop: false })
  })

  it('plays a clip it holds without asking again', async () => {
    const { player, played, fetchClip } = setup()
    player.handle(start())
    player.handle(piece(0, 1, [1, 2, 3, 4, 5]))
    await vi.waitFor(() => expect(played).toHaveLength(1))
    player.handle(start({ playId: 'p2' }))
    await vi.waitFor(() => expect(played).toHaveLength(2))
    expect(fetchClip).toHaveBeenCalledTimes(1)
  })

  it('refuses a clip whose bytes do not add up, and ignores pieces nobody waits on', async () => {
    const { player, played, onError } = setup()
    player.handle(piece(0, 1, [9], 'other'))
    player.handle(start())
    player.handle(piece(0, 1, [1, 2]))
    await vi.waitFor(() => expect(onError).toHaveBeenCalled())
    expect(played).toHaveLength(0)
  })

  it('stops a loop on stop, and does not start a one-shot whose time has passed', async () => {
    let t = 0
    const { player, played } = setup(() => t)
    player.handle(start({ loop: true }))
    player.handle(piece(0, 1, [1, 2, 3, 4, 5]))
    await vi.waitFor(() => expect(played).toHaveLength(1))
    player.handle({ op: 'stop', playId: 'p1' })
    expect(played[0]!.stop).toHaveBeenCalled()

    player.handle(start({ playId: 'late', clipId: 'c2' }))
    t = 5000
    player.handle(piece(0, 1, [1, 2, 3, 4, 5], 'c2'))
    await new Promise((r) => setTimeout(r, 0))
    expect(played).toHaveLength(1)
  })

  it('refuses a clip past 1 MiB before asking for it', () => {
    const { player, fetchClip } = setup()
    player.handle(start({ bytes: 1024 * 1024 + 1 }))
    expect(fetchClip).not.toHaveBeenCalled()
  })
})
