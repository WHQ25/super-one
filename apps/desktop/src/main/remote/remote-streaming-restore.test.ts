import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'
import { ChatRuntime } from '../../../../mobile/src/runtime'
import { ConnectionDelivery, deliveryPolicy } from '@superone/runtime/stream'
import { nativeRestoreClient, nativeSessionLoad } from '../session/native-restore.test-fixtures'

/** A phone's delivery; `summarized` when it opened the session progressively. */
function phone(summarized = false): ConnectionDelivery {
  const delivery = new ConnectionDelivery(deliveryPolicy('relay', 'phone'))
  if (summarized) delivery.views.open('session')
  return delivery
}
import { rowToChatMessage } from '../session/session-repo'

vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../session/realtime-timeline-repo', () => ({ loadRealtimeTimeline: () => null }))

afterEach(() => vi.useRealTimers())

describe('opening a running session from mobile', () => {
  it.each(['claude', 'codex'])('overrides interrupted history before the first %s paint', async (providerId) => {
    vi.useFakeTimers()
    const running: ChatMessage = {
      id: 'reply', role: 'assistant', status: 'streaming', providerId, createdAt: '',
      content: [{ type: 'text', text: 'Still working' }],
    }
    const persisted = rowToChatMessage({
      id: running.id, session_id: 'session', role: running.role, status: running.status,
      content_json: JSON.stringify(running.content), created_at: '', provider_id: providerId,
      metadata_json: null, checkpoint_id: null, resume_point_id: null,
    })
    expect(persisted.status).toBe('interrupted')
    // A row completed in memory may still have its last streaming checkpoint on disk.
    const earlier = { ...running, id: 'earlier', status: 'complete' as const }
    expect({ ...persisted, id: 'earlier' }.status).toBe('interrupted')
    const host = {
      snapshot: { messages: [earlier, running], harnessId: providerId },
      isStreaming: () => true,
      getPendingInteractions: () => [], getReplayEvents: () => [],
      getQueuedMessagesEvent: () => null,
      getCurrentSandboxInfo: () => undefined,
      getCurrentPermissionMode: () => 'default',
      getApiProviderId: () => null,
      getUiSettings: () => ({}), getSessionGoal: () => null,
    }
    const client = nativeRestoreClient(() => nativeSessionLoad(host as never, phone()))
    const paint = vi.fn()
    const runtime = new ChatRuntime(client as never, paint)
    await runtime.open('/project', 'session')
    expect(paint).toHaveBeenCalledTimes(1)
    expect(paint).toHaveBeenCalledWith(expect.objectContaining({
      status: 'streaming', messages: [
        expect.objectContaining({ id: 'earlier', status: 'complete' }),
        expect.objectContaining({ id: 'reply', status: 'streaming' }),
      ],
    }), true)
    expect(runtime.streaming).toBe(true)
    runtime.ingest([{ type: 'content_delta', messageId: 'reply', delta: { type: 'text', text: ' now' } }])
    expect(runtime.messages[1]).toMatchObject({ status: 'streaming', content: [{ text: 'Still working now' }] })
    runtime.ingest([{ type: 'message_interrupted', messageId: 'reply' }])
    expect(runtime.messages[1].status).toBe('interrupted')
    runtime.dispose()
  })
})


it('restores all composer context from passive history without sending View HTML or tool output', async () => {
  const app = { appInstanceId: 'view', status: 'result' as const, resourceUri: 'ui://cad',
    binding: { node: 'local', session: 'session', server: 'CAD', configGeneration: 1, configFingerprint: 'config' },
    resource: { html: 'private-html', hash: 'hash', meta: {} }, toolResult: { content: [], _meta: { private: 'tool-private' } },
    modelContext: { updateId: 'r1', content: [{ type: 'text', text: 'Selected part' }], source: { appInstanceId: 'view', server: 'CAD' } } }
  const history: ChatMessage[] = [{ id: 'old-view', role: 'assistant', status: 'complete', createdAt: '',
    content: [{ type: 'tool_result', toolUseId: 'call', summary: '', app }] }]
  const restored = await nativeSessionLoad(null, phone(true), history)
  expect((restored.activeTurn ?? [])).toEqual([])
  expect(restored.restore!.mcpAppContexts).toHaveLength(1)
  expect(restored.restore!.mcpAppContexts[0]).toMatchObject({ messageId: 'old-view', app: { modelContext: { updateId: 'r1' } } })
  expect(JSON.stringify(restored.restore!.mcpAppContexts)).not.toMatch(/private-html|tool-private/)
})

it('opens a session on the phone with the Ultracode the desktop session runs with', async () => {
  const host = {
    snapshot: { messages: [], harnessId: 'claude' },
    isStreaming: () => false,
    getPendingInteractions: () => [], getReplayEvents: () => [],
    getQueuedMessagesEvent: () => null,
    getCurrentSandboxInfo: () => undefined,
    getCurrentPermissionMode: () => 'default',
    getApiProviderId: () => null,
    getUiSettings: () => ({ ultracode: true }), getSessionGoal: () => null,
  }
  const client = nativeRestoreClient(() => nativeSessionLoad(host as never, phone()))
  const runtime = new ChatRuntime(client as never, () => {})
  await runtime.open('/project', 'session')
  expect(runtime.session.ultracode).toBe(true)
  runtime.dispose()
})
