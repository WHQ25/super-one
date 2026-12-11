/** SDK frames of one Claude advisor run, as `claude -p --include-partial-messages` emitted them (blob truncated). */

export const ADVISOR_CALL_ID = 'srvtoolu_01U68V66AgWQaaevfkrMVMTZ'
export const advisorUse = { type: 'server_tool_use', id: ADVISOR_CALL_ID, name: 'advisor', input: {} }

export function advisorResult(content: Record<string, unknown>) {
  return { type: 'advisor_tool_result', tool_use_id: ADVISOR_CALL_ID, content }
}

export function assistant(content: unknown[], timestamp: string, extra: Record<string, unknown> = {}) {
  return { type: 'assistant', parent_tool_use_id: null, session_id: 's', uuid: `a-${timestamp}`, timestamp, message: { id: 'msg_1', model: 'claude-opus-5-5', content }, ...extra }
}

export function streamEvent(event: Record<string, unknown>) {
  return { type: 'stream_event', parent_tool_use_id: null, session_id: 's', event }
}

export const usageWithAdvisor = {
  output_tokens: 30,
  iterations: [
    { type: 'message', input_tokens: 2, output_tokens: 26 },
    { type: 'advisor_message', model: 'claude-fable-5-2', input_tokens: 25078, output_tokens: 416 },
    { type: 'message', input_tokens: 2, output_tokens: 4 },
  ],
}

export function advisorCapturedTurn(result: Record<string, unknown>) {
  return [
    streamEvent({ type: 'message_start', message: { id: 'msg_1', model: 'claude-opus-5-5' } }),
    streamEvent({ type: 'content_block_start', index: 0, content_block: advisorUse }),
    streamEvent({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '' } }),
    assistant([advisorUse], '2026-12-01T14:36:26.365Z'),
    streamEvent({ type: 'content_block_stop', index: 0 }),
    streamEvent({ type: 'content_block_start', index: 1, content_block: advisorResult(result) }),
    assistant([advisorResult(result)], '2026-12-01T14:36:34.167Z'),
    streamEvent({ type: 'content_block_stop', index: 1 }),
    streamEvent({ type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } }),
    streamEvent({ type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'OK' } }),
    assistant([{ type: 'text', text: 'OK' }], '2026-12-01T14:36:35.000Z'),
    streamEvent({ type: 'content_block_stop', index: 2 }),
    streamEvent({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: usageWithAdvisor }),
    streamEvent({ type: 'message_stop' }),
  ]
}

export const DROPPED_ADVISOR_CALL_ID = 'srvtoolu_orphan'
export const droppedAdvisorUse = { ...advisorUse, id: DROPPED_ADVISOR_CALL_ID }
export const clientToolUse = { type: 'tool_use', id: 'toolu_client', name: 'ToolSearch', input: { query: 'x' } }

/** One block per frame, in message `id`. */
export function assistantIn(id: string, content: unknown[], timestamp: string) {
  const frame = assistant(content, timestamp)
  return { ...frame, message: { ...frame.message, id } }
}

/**
 * A message that issues the advisor beside a client tool call, reconstructed
 * from transcripts (block order and ids) in live stream order: the API ends it
 * on the client call without running the advisor, the client call gets its
 * result, and the model asks again in its next message.
 */
export function advisorBesideClientCall(blocks: unknown[] = [clientToolUse, droppedAdvisorUse]) {
  return [
    streamEvent({ type: 'message_start', message: { id: 'msg_a', model: 'claude-opus-5-5' } }),
    ...blocks.flatMap((block, index) => [
      streamEvent({ type: 'content_block_start', index, content_block: { ...(block as Record<string, unknown>), input: {} } }),
      assistantIn('msg_a', [block], `2026-12-08T16:11:58.48${index}Z`),
      streamEvent({ type: 'content_block_stop', index }),
    ]),
    streamEvent({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 40 } }),
    streamEvent({ type: 'message_stop' }),
    { type: 'user', parent_tool_use_id: null, session_id: 's', uuid: 'u-client', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: clientToolUse.id, content: 'ok' }] } },
  ]
}
