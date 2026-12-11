import { beforeEach, describe, expect, it, vi } from 'vitest'
import { wrapSessionMention } from '@superone/shared/miniapp-prompt-tags'

const host = vi.hoisted(() => ({
  listEnvironments: vi.fn(),
  getGateway: vi.fn(),
  refusal: vi.fn(async (): Promise<string | null> => null),
}))

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))
vi.mock('../environment/environment-host', () => ({
  getEnvironmentHost: () => ({ listEnvironments: host.listEnvironments, getGateway: host.getGateway }),
}))
vi.mock('../mcp/environment-archive-tools', () => ({ otherMachinesRefusal: host.refusal }))
vi.mock('../db/db-sessions', () => ({
  loadSessionState: (id: string) => id === 's-desk' ? {
    title: 'Desk work', provider: 'codex', selectedModel: 'gpt', gitBranch: 'main',
    messages: [{ id: 'u1', role: 'user', status: 'complete', providerId: 'codex', createdAt: '2026-12-11T00:00:00Z', content: [{ type: 'text', text: 'desk note' }] }],
  } : null,
}))
vi.mock('../db/database', () => ({ getDb: () => ({ prepare: () => ({ get: () => ({ created_at: '2026-12-10T00:00:00Z', tags_json: '[]' }) }) }) }))

const { prefetchSessionMentions } = await import('./mention-context')

const items = [
  { connectionId: 'local', environmentId: 'env-desk', kind: 'local' },
  { connectionId: 'c-node', environmentId: 'env-node', kind: 'remote' },
]
const block = (id: string, role: 'user' | 'assistant', text: string, sortOrder: number) => ({
  id, role, text, createdAt: 1_765_000_000_000, sortOrder, content: [{ type: 'text', text }],
})

describe('prefetchSessionMentions', () => {
  const get = vi.fn()
  const listMessages = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    host.listEnvironments.mockResolvedValue(items)
    host.getGateway.mockReturnValue({ sessions: { get, listMessages } })
    get.mockResolvedValue({ title: 'Node work', harnessId: 'claude', model: 'opus', createdAt: 1, updatedAt: 2 })
    listMessages.mockResolvedValue({ sessionId: 's-node', messages: [block('u1', 'user', 'Hello', 7), block('a1', 'assistant', 'Hi', 8)], cursor: null, hasMore: true })
  })

  it('reads a session on another machine through its gateway', async () => {
    const text = `see ${wrapSessionMention('s-node', 'Node work', undefined, 'env-node')}`
    const [data] = await prefetchSessionMentions(text, { sessionId: 's-here', connectionId: 'local' })
    expect(host.getGateway).toHaveBeenCalledWith('env-node')
    expect(listMessages).toHaveBeenCalledWith(expect.objectContaining({ session: { environmentId: 'env-node', sessionId: 's-node' } }))
    expect(data).toMatchObject({ sessionId: 's-node', environmentId: 'env-node', title: 'Node work', harness: 'claude', messageCount: 9 })
    expect(data!.messages.map((m) => m.id)).toEqual(['u1', 'a1'])
  })

  it('reads a session on this desktop for a node, which cannot reach it', async () => {
    const text = wrapSessionMention('s-desk', 'Desk work', undefined, 'env-desk')
    const [data] = await prefetchSessionMentions(text, { sessionId: 's-node-agent', connectionId: 'c-node' })
    expect(host.getGateway).not.toHaveBeenCalled()
    expect(data).toMatchObject({ sessionId: 's-desk', environmentId: 'env-desk', title: 'Desk work', harness: 'codex', messageCount: 1 })
    expect(data!.messages[0]!.content).toEqual([{ type: 'text', text: 'desk note' }])
  })

  it('skips tags without a host and tags naming the receiving host', async () => {
    const text = `${wrapSessionMention('s-a', 'A')} ${wrapSessionMention('s-b', 'B', undefined, 'env-node')}`
    expect(await prefetchSessionMentions(text, { sessionId: 's-here', connectionId: 'c-node' })).toEqual([])
    expect(host.getGateway).not.toHaveBeenCalled()
  })

  it('reads nothing for a caller held to its own machine', async () => {
    host.refusal.mockResolvedValueOnce('bot may not read other machines')
    const text = wrapSessionMention('s-desk', 'Desk', undefined, 'env-desk')
    expect(await prefetchSessionMentions(text, { sessionId: 's-bot', connectionId: 'c-node' })).toEqual([])
    expect(host.refusal).toHaveBeenCalledWith('s-bot', 'c-node')
  })

  it('leaves an unreachable machine to the reminder', async () => {
    listMessages.mockRejectedValueOnce(new Error('offline'))
    const text = wrapSessionMention('s-node', 'Node work', undefined, 'env-node')
    expect(await prefetchSessionMentions(text, { sessionId: 's-here', connectionId: 'local' })).toEqual([])
  })
})
