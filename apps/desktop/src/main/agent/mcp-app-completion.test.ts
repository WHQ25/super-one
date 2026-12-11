import { expect, it } from 'vitest'
import type { ChatMessage, CodexMcpToolCallItem } from '@superone/shared/agent-types'
import type { ToolAppAttachment } from '@superone/shared/mcp-apps'
import { createCodexContentStream } from '@superone/shared/codex-content'
import { findMcpAppAttachment, updateMcpAppAttachments } from '@superone/shared/mcp-apps-state'
import { applyCodexEventToRuntime, finalizeCodexAssistantMessage, type CodexSessionRuntime } from './codex-session-runtime'
import { applyMessageEventToRuntime, type MessageSessionRuntime } from './message-session-runtime'

const app: ToolAppAttachment = { appInstanceId: 'view', binding: { node: 'local', session: 's', server: 'cad', configGeneration: 1, configFingerprint: 'cfg' }, origin: { providerSessionId: 'thread' }, resourceUri: 'ui://cad', status: 'pending' }
const hostState = { resource: { hash: 'a'.repeat(64), meta: { prefersBorder: true } }, presentation: { toolTitle: 'Host title' }, modelContext: { updateId: 'u', content: [{ type: 'text' as const, text: 'Selection' }], source: { appInstanceId: 'view', server: 'cad' } } }
const message: ChatMessage = { id: 'm', role: 'assistant', providerId: 'codex', status: 'streaming', content: [], createdAt: '' }
const item: CodexMcpToolCallItem = { id: 'call', type: 'mcp_tool_call', server: 'cad', tool: 'library', arguments: {}, status: 'in_progress', app }

it('keeps host resource/context/presentation through Codex streaming and final completion', () => {
  const stream = createCodexContentStream()
  const apply = (runtime: CodexSessionRuntime, next: CodexMcpToolCallItem) => stream.update(next).reduce((current, { delta, replace }) =>
    applyCodexEventToRuntime(current, { type: 'content_delta', messageId: 'm', delta, ...(replace ? { replace } : {}) }), runtime)
  let runtime = apply({ projectPath: '/project', sessionId: 's', messages: [{ ...message, metadata: { codex: { threadId: 'thread', usage: null, items: [] } } }], totalCostUsd: 0, contextTokens: 0, gitBranch: null, worktreePath: null, streamingTokensByMessageId: {}, lastUsageByMessageId: {} }, item)
  runtime.messages = updateMcpAppAttachments(runtime.messages, 'view', hostState)
  runtime = apply(runtime, { ...item, status: 'completed', app: { ...app, status: 'result', toolResultOmitted: { bytes: 1050849, reason: 'size_limit' } } })
  expect(findMcpAppAttachment(runtime.messages, 'view')?.app).toMatchObject(hostState)
  runtime = finalizeCodexAssistantMessage(runtime, { messageId: 'm', status: 'complete', text: 'done', result: { threadId: 'thread', finalResponse: 'done', items: [], usage: null } })
  expect(findMcpAppAttachment(runtime.messages, 'view')?.app).toMatchObject({ ...hostState, status: 'result', toolResultOmitted: { reason: 'size_limit' } })
})

it('keeps host resource/context/presentation through Claude result and completion events', () => {
  let runtime: MessageSessionRuntime = { projectPath: '/project', sessionId: 's', messages: [{ ...message, providerId: 'claude', content: [{ type: 'tool_use', toolUseId: 'call', toolName: 'cad.library', input: '{}', status: 'streaming', app }] }], totalCostUsd: 0, contextTokens: 0, gitBranch: null, worktreePath: null, taskProgress: {}, session: null }
  runtime.messages = updateMcpAppAttachments(runtime.messages, 'view', hostState)
  runtime = applyMessageEventToRuntime(runtime, { type: 'content_delta', messageId: 'm', delta: { type: 'tool_result', toolUseId: 'call', summary: 'done', app: { ...app, status: 'result' } } })
  runtime = applyMessageEventToRuntime(runtime, { type: 'message_complete', messageId: 'm' })
  expect(findMcpAppAttachment(runtime.messages, 'view')?.app).toMatchObject({ ...hostState, status: 'result' })
})
