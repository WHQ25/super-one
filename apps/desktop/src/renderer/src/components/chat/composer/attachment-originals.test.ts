/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AttachmentOriginalStatus } from '@superone/shared/agent-types'

const f = vi.hoisted(() => ({ downscaled: true, prepare: vi.fn(), toast: vi.fn() }))
vi.mock('./image-compress', () => ({
  downscaleImage: async (file: File) => ({ attachment: { name: file.name, mimeType: 'image/png', base64: 'QUJD' }, downscaled: f.downscaled }),
  base64ToFile: (base64: string, type: string, name: string) => new File([base64], name, { type }),
}))
vi.mock('./media-composer/prepare-media-target', () => ({ prepareMediaTarget: f.prepare }))
vi.mock('sonner', () => ({ toast: { error: f.toast } }))
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import { buildChatImage, originalPending, stageImagePath, stageRemoteFile, uploadPending, useOriginalUploads, waitForOriginals } from './attachment-originals'

const previous = useChatStore.getState()
const app = { getPathForFile: vi.fn(() => ''), stageAttachmentOriginal: vi.fn(), stageRemoteFile: vi.fn(), attachmentOriginalStatus: vi.fn(), retryAttachmentOriginal: vi.fn() }
const local = { projectPath: '/repo', sessionId: 'local' }
const remote = { projectPath: 'remote:node:/repo', sessionId: 'draft' }
const file = () => new File(['big'], 'photo.png', { type: 'image/png' })

beforeEach(() => {
  vi.clearAllMocks()
  f.downscaled = true
  Object.assign(window, { app })
  app.stageAttachmentOriginal.mockImplementation(async ({ sessionId }: { sessionId: string }) => ({ path: `/staged/${sessionId}/photo.png` }))
  app.attachmentOriginalStatus.mockImplementation(async (paths: string[]) => Object.fromEntries(paths.map(path => [path, { state: 'ready' }])))
  useOriginalUploads.setState({ statuses: {} })
  useChatStore.setState({ activeProject: local.projectPath, projectSessions: {
    [local.projectPath]: { ...createDefaultProjectState(), _activeSessionId: local.sessionId, _sessions: { [local.sessionId]: createDefaultPerSessionState() } },
  } })
})
afterEach(() => useChatStore.setState(previous))

it('keeps no separate original for an image the agent sees unchanged', async () => {
  f.downscaled = false
  expect((await buildChatImage(file(), local))!.attachment.originalPath).toBeUndefined()
  expect(app.stageAttachmentOriginal).not.toHaveBeenCalled()
})

it('stages the file on disk for a local session without re-reading it', async () => {
  const image = await buildChatImage(file(), local, '/Users/me/photo.png')
  expect(app.stageAttachmentOriginal).toHaveBeenCalledWith(expect.objectContaining({ ...local, sourcePath: '/Users/me/photo.png' }))
  expect(image).toEqual({ attachment: expect.objectContaining({ originalPath: '/staged/local/photo.png' }), target: local })
})

it('gives a remote draft its node session first and follows the new id', async () => {
  f.prepare.mockResolvedValue({ ...remote, sessionId: 'node-session' })
  const image = await buildChatImage(file(), remote)
  expect(app.stageAttachmentOriginal).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'node-session', bytes: expect.any(Uint8Array) }))
  expect(image!.target).toEqual({ ...remote, sessionId: 'node-session' })
})

it('does not attach an image whose original cannot be kept, and says so', async () => {
  app.stageAttachmentOriginal.mockRejectedValue(new Error('disk full'))
  expect(await buildChatImage(file(), local)).toBeNull()
  expect(f.toast).toHaveBeenCalledWith(expect.any(String), { description: 'disk full' })
})

it('holds an attachment until its original is ready, and fails the wait when the upload fails', async () => {
  const statuses: Record<string, AttachmentOriginalStatus> = { '/a': { state: 'uploading', progress: 0.5 } }
  expect(originalPending({ name: 'a', mimeType: 'image/png', base64: '', originalPath: '/a' }, statuses)).toBe(true)
  expect(originalPending({ name: 'a', mimeType: 'image/png', base64: '' }, statuses)).toBe(false)

  await expect(waitForOriginals(['/ready'])).resolves.toBeUndefined()
  app.attachmentOriginalStatus.mockResolvedValue({ '/broken': { state: 'failed', retryable: true } })
  await expect(waitForOriginals(['/broken'])).rejects.toThrow()
})

it('stages a dropped file for a remote draft in its node session and tracks the upload', async () => {
  f.prepare.mockResolvedValue({ ...remote, sessionId: 'node-session' })
  app.stageRemoteFile.mockResolvedValue({ path: '/zone/node-session/attachment/t/report.xlsx', nodePath: '/node/sync/node-session/attachment/t/report.xlsx' })
  app.attachmentOriginalStatus.mockImplementation(async (paths: string[]) => Object.fromEntries(paths.map(path => [path, { state: 'uploading', progress: 0.5 }])))
  const staged = await stageRemoteFile('/Users/me/report.xlsx', 'report.xlsx', remote)
  expect(app.stageRemoteFile).toHaveBeenCalledWith({ ...remote, sessionId: 'node-session', sourcePath: '/Users/me/report.xlsx' })
  expect(staged).toEqual({
    nodePath: '/node/sync/node-session/attachment/t/report.xlsx',
    uploadPath: '/zone/node-session/attachment/t/report.xlsx',
    target: { ...remote, sessionId: 'node-session' },
  })
  expect(uploadPending(staged!.uploadPath, useOriginalUploads.getState().statuses)).toBe(true)
})

it('names nothing when a file cannot be staged, and says so', async () => {
  f.prepare.mockResolvedValue(remote)
  app.stageRemoteFile.mockRejectedValue(new Error('This remote node cannot receive files'))
  expect(await stageRemoteFile('/Users/me/report.xlsx', 'report.xlsx', remote)).toBeNull()
  expect(f.toast).toHaveBeenCalledWith(expect.any(String), { description: 'This remote node cannot receive files' })
})

it('returns local disk paths directly and persists memory-only bytes or remote files via stageImagePath', async () => {
  expect(await stageImagePath({ name: 'street.jpg', mimeType: 'image/jpeg', sourcePath: '/tmp/street.jpg' }, local)).toEqual({ path: '/tmp/street.jpg' })
  expect(app.stageAttachmentOriginal).not.toHaveBeenCalled()

  app.stageAttachmentOriginal.mockResolvedValueOnce({ path: '/attachments/mask.png' })
  expect(await stageImagePath({ name: 'mask.png', mimeType: 'image/png', base64: 'QUJD' }, local)).toEqual({ path: '/attachments/mask.png' })
  expect(app.stageAttachmentOriginal).toHaveBeenCalledWith(expect.objectContaining({ ...local, name: 'mask.png', mimeType: 'image/png', bytes: expect.any(Uint8Array) }))

  f.prepare.mockResolvedValue({ ...remote, sessionId: 'node-session' })
  app.stageAttachmentOriginal.mockResolvedValueOnce({ path: '/zone/node-session/attachment/mask.png', nodePath: '/node/sync/node-session/attachment/mask.png' })
  const remoteStaged = await stageImagePath({ name: 'mask.png', mimeType: 'image/png', base64: 'QUJD' }, remote)
  expect(remoteStaged).toEqual({
    path: '/node/sync/node-session/attachment/mask.png',
    uploadPath: '/zone/node-session/attachment/mask.png',
    target: { ...remote, sessionId: 'node-session' },
  })
})
