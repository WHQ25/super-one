import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import type { RpcContext } from '@superone/runtime/server'

vi.mock('../../logger', () => ({ default: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } }))
vi.mock('../../remote/mobile-log', () => ({ appendMobileLog: (deviceId: string, entries: unknown[]) => (deviceId === 'phone-1' ? entries.length : -1) }))
vi.mock('../../session/history-navigation', () => ({ loadSessionHistoryIndex: (sessionId: string) => ({ sessionId, turns: [] }) }))

import { createPhoneMethods, type PhoneMethodHost } from '../../remote/phone-methods'
import { connectPhone, phoneDomain } from '../phone-endpoint-test-fixtures'

const cleanup: Array<() => void> = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

function methodsDomain() {
  const agent = {
    remoteSystemInfo: vi.fn(async (projectPath: string, provider: string) => ({ projectPath, provider, models: [] })),
    remoteProjectResources: vi.fn(async (projectPath: string) => ({ cwd: projectPath })),
    remoteHarnessOptions: vi.fn(async () => ({ options: [{ key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude' }] })),
    remoteAttachment: vi.fn(() => undefined),
    remoteSessionActivity: vi.fn(() => []),
    remoteSearchMentions: vi.fn(async () => ({ results: [] })),
    remoteSearchMcpMentions: vi.fn(async () => ({ results: [] })),
    remoteReadMcpMentions: vi.fn(async () => ({ resources: [] })),
    remoteMcpServers: vi.fn(async () => ({ servers: [] })),
    markRemoteSeen: vi.fn(),
    markRemoteUnseen: vi.fn(),
    remoteListDirectory: vi.fn(async (path: string) => ({ items: [{ name: 'src', isDirectory: true }], appliedIgnoreMode: 'none', path })),
    remoteCreateDirectory: vi.fn(async () => {}),
    remoteUsage: vi.fn(async () => ({ usage: null })),
    remoteReadFile: vi.fn(async () => ({ ok: true, inline: true, text: 'hi' })),
    remoteVideoPoster: vi.fn(async () => ({ ok: true, poster: null })),
    remoteUpload: vi.fn(async () => ({ ok: true })),
    remoteUploadComplete: vi.fn(async () => ({ ok: true })),
  }
  const desktopPair = vi.fn(async () => ({ code: 'abc' }))
  const registerPush = vi.fn(() => true)
  const host = { agent, desktopPair, registerPush } as unknown as PhoneMethodHost
  const methods = createPhoneMethods(host)
  return { ...phoneDomain(cleanup, { phoneMethods: methods }), agent, desktopPair, registerPush, methods }
}

describe('phone endpoint: desktop methods', () => {
  it('requires write or access scopes before invoking extension side effects', async () => {
    const { domain, methods, agent, desktopPair } = methodsDomain()
    const ctx = { ...domain.clientContext(), client: { clientSessionId: 'reader', scopes: ['session:read', 'workspace:read', 'environment:read'] } } as RpcContext
    for (const method of ['files.mkdir', 'files.upload', 'files.uploadComplete', 'widget.saveTemplate', 'git.setDefaultClonePath', 'client.mintNodeCode', 'client.pairNode']) {
      expect(await methods.dispatch(method, {}, ctx)).toMatchObject({ error: { code: 'forbidden' } })
    }
    expect(agent.remoteCreateDirectory).not.toHaveBeenCalled()
    expect(agent.remoteUpload).not.toHaveBeenCalled()
    expect(agent.remoteUploadComplete).not.toHaveBeenCalled()
    expect(desktopPair).not.toHaveBeenCalled()
  })

  it('advertises them to phones and resolves projects and sessions by id', async () => {
    const { domain, agent, projectDir } = methodsDomain()
    const phone = await connectPhone(domain)
    const { capabilities } = await phone.rpc<ExecutionEnvironmentDescriptor>('environment.descriptor')
    expect(capabilities.methods).toEqual(expect.arrayContaining(['harness.systemInfo', 'sessionList.page', 'client.markSeen', 'client.pairNode']))

    expect(await phone.rpc('harness.systemInfo', { projectId: 'p1', harnessId: 'codex' })).toEqual({ projectPath: projectDir, provider: 'codex', models: [] })
    await expect(phone.rpc('harness.systemInfo', { projectId: 'nope', harnessId: 'codex' })).rejects.toMatchObject({ code: 'not_found' })
    await phone.rpc('client.markSeen', { sessionId: 'own' })
    expect(agent.markRemoteSeen).toHaveBeenCalledWith('own')
    await phone.rpc('client.markUnseen', { sessionId: 'own' })
    expect(agent.markRemoteUnseen).toHaveBeenCalledWith('own')
    await expect(phone.rpc('client.markSeen', { sessionId: 'missing' })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('registers the asking phone for pushes and refuses anything but an Expo token', async () => {
    const { domain, registerPush } = methodsDomain()
    const phone = await connectPhone(domain)
    const token = 'ExponentPushToken[abcdefghijklmnop]'
    expect(await phone.rpc('client.registerPush', { token, route: 'pairing-1' })).toEqual({ registered: true })
    expect(registerPush).toHaveBeenCalledWith(expect.any(String), token, 'pairing-1')
    expect(registerPush.mock.calls[0]![0]).not.toMatch(/^phone:/)
    await phone.rpc('client.registerPush', { token: null })
    expect(registerPush).toHaveBeenLastCalledWith(expect.any(String), null, null)
    await expect(phone.rpc('client.registerPush', { token: 'https://evil.example/' })).rejects.toMatchObject({ code: 'invalid_argument' })
  })

  it('answers client-scoped methods for the asking phone', async () => {
    const { domain, desktopPair } = methodsDomain()
    const phone = await connectPhone(domain)
    expect(await phone.rpc('client.appendLog', { entries: [{ m: 1 }, { m: 2 }] })).toEqual({ written: 2 })
    expect(await phone.rpc('client.mintNodeCode', { controllerName: 'iPhone' })).toEqual({ code: 'abc' })
    expect(desktopPair).toHaveBeenCalledWith({ kind: 'mint', controllerName: 'iPhone' })
    await expect(phone.rpc('client.pairNode', { nodeCode: 'x' })).rejects.toMatchObject({ code: 'invalid_argument' })
  })

  it('reads a session history index and refuses a gone attachment', async () => {
    const { domain } = methodsDomain()
    const phone = await connectPhone(domain)
    expect(await phone.rpc('session.historyIndex', { sessionId: 'own' })).toEqual({ sessionId: 'own', turns: [] })
    await expect(phone.rpc('session.attachment', { sessionId: 'own', messageId: 'm', name: 'a.png' })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('reads host files over the asking phone\'s link', async () => {
    const { domain, agent } = methodsDomain()
    const lan = await connectPhone(domain, { transport: 'lan' })
    expect(await lan.rpc('files.read', { path: '/tmp/a.txt', preferInline: true })).toEqual({ ok: true, inline: true, text: 'hi' })
    expect(agent.remoteReadFile).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/tmp/a.txt', preferInline: true }), { deviceId: 'phone-1', transport: 'lan' })
    const relay = await connectPhone(domain, { transport: 'relay' })
    await relay.rpc('files.upload', { uploadId: 'u1', name: 'a.png', size: 3, targetDir: '/tmp' })
    expect(agent.remoteUpload).toHaveBeenLastCalledWith(expect.objectContaining({ uploadId: 'u1', transport: 'relay' }))
    await relay.rpc('files.uploadComplete', { uploadId: 'u1' })
    expect(agent.remoteUploadComplete).toHaveBeenCalledWith('u1')
  })
})
