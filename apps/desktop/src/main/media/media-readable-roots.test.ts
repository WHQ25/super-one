import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@superone/acp/antigravity-profile', () => ({
  resolveAntigravityBrainRoots: () => [
    '/superoneHome/antigravity/profile/antigravity-acp/brain',
    '/superoneHome/antigravity/profile/brain',
  ],
}))
vi.mock('../media-gen/paths', () => ({
  mediaGenOutputRoot: () => '/userData/media-gen/outputs',
}))
vi.mock('../recent-folders', () => ({
  getRecentFolders: () => [{ path: '/projects/app' }],
}))
vi.mock('../session/session-repo', () => ({
  listWorktreePaths: () => ['/projects/app/.worktrees/x'],
}))
vi.mock('@superone/runtime/fs', async (importOriginal) => ({
  ...await importOriginal<typeof import('@superone/runtime/fs')>(),
  getReadableAssetRoots: (projectRoots: string[]) => [
    ...projectRoots,
    '/Users/alice/.grok/sessions',
  ],
}))

vi.mock('electron', () => ({ app: { getPath: () => '/userData' } }))
const grants = vi.hoisted(() => ({ add: vi.fn(), has: vi.fn(() => false) }))
vi.mock('./media-file-grants', () => ({ mediaFileGrants: () => grants }))
import { builtInCaptureRoots, RECORDING_ROOT, syncZoneRoot } from './media-output-paths'

import { getMediaReadableRoots, grantPreviewMedia } from './media-readable-roots'

describe('getMediaReadableRoots', () => {
  it('includes SuperOne-owned media roots so restored media is not 403d', () => {
    expect(getMediaReadableRoots()).toEqual([
      '/projects/app',
      '/projects/app/.worktrees/x',
      // Every session artifact — captures, generations, agent deliverables — lives here now.
      '/userData/sync',
      // Legacy: generations and captures written before the sync zone existed.
      '/userData/media-gen/outputs',
      ...builtInCaptureRoots(),
      '/superoneHome/antigravity/profile/antigravity-acp/brain',
      '/superoneHome/antigravity/profile/brain',
      // Still readable: transcripts saved before the move link recordings here.
      '/userData/recordings',
      '/Users/alice/.grok/sessions',
    ])
  })

  it('keeps recordings saved under the old userData root playable after the move to temp', () => {
    const roots = getMediaReadableRoots()
    expect(roots).toContain('/userData/recordings')
    expect(roots).toContain(RECORDING_ROOT)
  })

  it('keeps every legacy capture and generation root readable after artifacts moved to the sync zone', () => {
    const roots = getMediaReadableRoots()
    expect(roots).toContain(syncZoneRoot())
    // A transcript saved before the move links its screenshot under the temp root and its
    // generated image under media-gen/outputs; neither may start 403ing.
    for (const legacy of [...builtInCaptureRoots(), '/userData/media-gen/outputs']) expect(roots).toContain(legacy)
  })
})

describe('grantPreviewMedia', () => {
  it('grants an existing media file outside the roots by exact path, and nothing else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'preview-grant-'))
    try {
      for (const name of ['shot.png', 'clip.mp4', 'notes.txt']) writeFileSync(join(dir, name), 'x')
      grantPreviewMedia(join(dir, 'shot.png'))
      grantPreviewMedia(join(dir, 'clip.mp4'))
      grantPreviewMedia(join(dir, 'notes.txt'))
      grantPreviewMedia(join(dir, 'missing.png'))
      expect(grants.add.mock.calls.map(([p]) => p.endsWith('shot.png') || p.endsWith('clip.mp4'))).toEqual([true, true])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
