import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'
import type { EnvironmentEventEnvelope, SessionLoadResult } from '@superone/shared/environment'
import { ConnectionDelivery, deliveryPolicy } from '../stream'
import { RoutedDelivery } from './member-route-delivery'

const canonical: ChatMessage = { id: 'voice-task', role: 'assistant', providerId: 'claude', status: 'complete', createdAt: '',
  content: [{ type: 'thinking', thinking: 'canonical backing detail' }] }
function load(version = 1): SessionLoadResult {
  return { sessionId: 's', state: {}, messages: [], before: null,
    cursor: { sequence: String(version), version, epoch: 'epoch' },
    restore: { sourceEnvironmentId: 'source', mcpAppContexts: [], isWorktree: false, worktreePath: null,
      gitBranch: null, worktreeMissing: false, realtimeHasTimeline: true, realtimeThreadMessages: [canonical] },
  }
}

describe('routed voice backing details', () => {
  it('expands canonical backing rows outside the loaded chat page without sending their bodies', () => {
    const views = new RoutedDelivery(), delivery = new ConnectionDelivery(deliveryPolicy('relay', 'phone'))
    const result = views.load('source', load(), delivery)
    expect(result.restore?.realtimeThreadMessages?.[0].content[0]).toMatchObject({ thinking: '', remoteDetail: '["voice-task","thinking",0]' })
    expect(views.detail('source', { sessionId: 's', subscriptionId: 'detail', detailRef: '["voice-task","thinking",0]' }, delivery).text).toBe('canonical backing detail')
    expect(canonical.content[0]).toMatchObject({ thinking: 'canonical backing detail' })
    expect(() => views.detail('other', { sessionId: 's', subscriptionId: 'other', detailRef: '["voice-task","thinking",0]' }, delivery)).toThrow('Detail not found')
  })
  it('retains backing rows through paging and replaces them with the next authoritative restore', () => {
    const views = new RoutedDelivery(), delivery = new ConnectionDelivery(deliveryPolicy('relay', 'phone'))
    views.load('source', load(), delivery)
    const page = { ...load(), restore: undefined }
    views.load('source', page, delivery, false)
    const input = { sessionId: 's', subscriptionId: 'detail', detailRef: '["voice-task","thinking",0]' }
    expect(views.detail('source', input, delivery).text).toBe('canonical backing detail')
    const latest = load(2)
    latest.restore!.realtimeThreadMessages = []
    views.load('source', latest, delivery)
    expect(() => views.detail('source', input, delivery)).toThrow('Detail not found')
  })
})

describe('routed live frames', () => {
  it.each(['load', 'window'] as const)('expands an interrupted turn into its row and idle status at the source version (%s)', (open) => {
    const views = new RoutedDelivery(), delivery = new ConnectionDelivery(deliveryPolicy('relay', 'phone'))
    if (open === 'load') views.load('source', load(), delivery)
    else views.window('source', { sessionId: 's', schema: 1, messages: [], older: null, newer: null, total: 0,
      cursor: { sequence: '1', version: 1, epoch: 'epoch' } }, delivery, 'phone')
    const envelope = (version: number, eventType: string, payload: unknown): EnvironmentEventEnvelope => ({ eventId: `e${version}`, sequence: String(version), timestamp: 1,
      environmentId: 'source', aggregateType: 'session', aggregateId: 's', eventType, eventVersion: 1, sessionVersion: version, payload })
    const frame = views.frame('source', { sequence: '4', epoch: 'epoch', events: [
      envelope(2, 'session.turn_started', {}),
      envelope(3, 'session.agent_event', { event: { type: 'message_start', message: { id: 'a', role: 'assistant', status: 'streaming', createdAt: '', content: [] } } }),
      envelope(4, 'session.turn_interrupted', { reason: 'client_interrupt' }),
    ] }, delivery, () => {})
    expect(frame.events.filter(event => event.sessionVersion === 4).map(event => (event.payload as { event: { type: string; status?: string } }).event))
      .toEqual([expect.objectContaining({ type: 'message_interrupted', messageId: 'a' }), expect.objectContaining({ type: 'status_change', status: 'idle' })])
  })
})
