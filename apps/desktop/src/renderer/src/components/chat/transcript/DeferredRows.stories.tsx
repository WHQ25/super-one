import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import type { ChatMessage as ChatMessageType } from '@superone/shared/agent-types'
import { withCodexContent } from '@superone/shared/codex-content'
import { useAppStore } from '@/stores/app'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import { createDetailClient, type DetailUpdate } from '@superone/chat-core'
import type { CodexCollabToolCallItem, CodexCommandExecutionItem, CodexFileChangeItem } from '@superone/shared/agent-types'
import { DetailScopeProvider } from '@superone/chat-view/detail-scope'
import { ToolBlock } from '../tool-blocks/ToolBlock'
import { CodexCommandBlock } from '../tool-blocks/CodexCommandBlock'
import { ChatMessage } from './ChatMessage'
import { DesktopReasoning } from './ReasoningBlock'

type LoadState = 'loaded' | 'loading' | 'error'

const DIFF = '@@ -1,3 +1,3 @@\n export function greet(name: string) {\n-  return `Hi ${name}`\n+  return `Hello, ${name}!`\n }\n'
const LONG_OUTPUT = Array.from({ length: 60 }, (_, i) => `test/suite-${i}.test.ts ✓ ${i * 3 + 2} passed`).join('\n')

const command: CodexCommandExecutionItem = { id: 'cmd', type: 'command_execution', command: 'bun run test', aggregatedOutput: '', status: 'completed', exitCode: 0, remoteDetail: 'cmd' }
const fileChange: CodexFileChangeItem = { id: 'patch', type: 'file_change', status: 'completed', remoteDetail: 'patch',
  changes: [{ path: '/repo/src/greet.ts', kind: 'update', toolLineDelta: { added: 1, removed: 1 } }] }
const collab: CodexCollabToolCallItem = { id: 'spawn', type: 'collab_tool_call', tool: 'spawnAgent', status: 'completed', remoteDetail: 'spawn',
  receiverThreadIds: ['child'], agentsStates: { child: { status: 'completed', nickname: 'Test runner', role: 'worker' } } }

/** A legacy Codex turn whose patch and agent card are summarized: drawn from derived content. */
const legacyTurn: ChatMessageType = { id: 'turn', role: 'assistant', status: 'complete', content: [], createdAt: '', providerId: 'codex',
  metadata: { codex: { threadId: 'thread', usage: null, items: [fileChange, collab] } } }

/** What the remote machine returns for each summarized row; a Codex row's detail is its whole item. */
const DETAILS: Record<string, string> = {
  bash: JSON.stringify({ input: JSON.stringify({ command: 'bun run test', description: 'Run the tests' }), result: LONG_OUTPUT }),
  grep: JSON.stringify({ input: JSON.stringify({ pattern: 'greet', path: '/repo/src' }), result: '/repo/src/greet.ts\n/repo/src/index.ts' }),
  edit: JSON.stringify({ input: JSON.stringify({ file_path: '/repo/src/greet.ts' }), toolDiff: DIFF, toolLineDelta: { added: 1, removed: 1 } }),
  write: JSON.stringify({ input: JSON.stringify({ file_path: '/repo/src/note.ts' }), toolDiff: '+export const note = "Hello"', toolLineDelta: { added: 1, removed: 0 } }),
  cmd: JSON.stringify({ item: { ...command, aggregatedOutput: LONG_OUTPUT }, input: JSON.stringify({ command: 'bun run test' }), result: LONG_OUTPUT }),
  patch: JSON.stringify({ item: { ...fileChange, changes: [{ ...fileChange.changes[0], diff: DIFF }] } }),
  spawn: JSON.stringify({ item: { ...collab, prompt: 'Run the test suite and report failures.', childItems: { child: [
    { ...command, id: 'child-cmd', remoteDetail: undefined, aggregatedOutput: 'All tests passed' },
  ] } } }),
  think: 'The greeting should end with punctuation, so update the template literal and keep the signature.',
  tabs: JSON.stringify({ input: JSON.stringify({ action: 'list', description: 'List open tabs' }),
    result: 'tabs[2]{id,title,url}:\n  t1,Docs,https://docs.example.com\n  t2,Storybook,http://localhost:6006' }),
  devices: JSON.stringify({ input: JSON.stringify({ description: 'Find a simulator' }),
    result: JSON.stringify({ running: [{ id: 'a', name: 'iPhone 17 Pro', runtime: 'iOS 26', running: true }], recent: [{ id: 'b', name: 'Pixel 9', runtime: 'Android 16' }] }) }),
  wait: JSON.stringify({ input: JSON.stringify({ tab: 't1', text: 'ready' }), result: '[Error] The tab exited before “ready” appeared', isError: true }),
  inbox: JSON.stringify({ input: '{}', result: JSON.stringify({ status: 'ok', remaining: 1,
    messages: [{ from: { title: 'Reviewer', sessionId: 'peer' }, content: 'Both findings are confirmed; the fix covers them.' }] }) }),
}

/** SuperOne rows whose shell carries their collapsed header (`remoteHeader`), as a node sends them. */
function HeaderRows() {
  return (
    <>
      <ToolBlock toolName="mcp__superone__browser_tabs" toolUseId="tabs" input={JSON.stringify({ action: 'list', description: 'List open tabs' })}
        status="complete" remoteDetail="tabs" remoteHeader result="tabs[2]" />
      <ToolBlock toolName="mcp__superone__device_list" toolUseId="devices" input={JSON.stringify({ description: 'Find a simulator' })}
        status="complete" remoteDetail="devices" remoteHeader result={JSON.stringify({ total: 2 })} />
      <ToolBlock toolName="mcp__superone__terminal_wait_for" toolUseId="wait" input={JSON.stringify({ tab: 't1', text: 'ready' })}
        status="complete" remoteDetail="wait" remoteHeader result="[Error] The tab exited before “ready” appeared" isError />
      <ToolBlock toolName="mcp__superone__session_collab_retrieve" toolUseId="inbox" input="{}"
        status="complete" remoteDetail="inbox" remoteHeader result={JSON.stringify({ status: 'ok', remaining: 1, messages: [0] })} />
    </>
  )
}

/** A detail client whose transport answers from `DETAILS`; `error` fails each row's first attempt so retry recovers. */
function storyClient(state: LoadState) {
  const failed = new Set<string>()
  return createDetailClient({
    subscribe: async (target): Promise<DetailUpdate> => {
      if (state === 'loading') return new Promise(() => {})
      if (state === 'error' && !failed.has(target.detailRef)) { failed.add(target.detailRef); throw new Error('The machine went offline') }
      return { subscriptionId: '', revision: 0, offset: 0, text: DETAILS[target.detailRef] ?? '' }
    },
    unsubscribe: () => {},
  }, { newId: () => crypto.randomUUID() })
}

function Scenario({ state = 'loaded', narrow = false, streaming = false }: { state?: LoadState; narrow?: boolean; streaming?: boolean }) {
  const [scope] = useState(() => {
    useAppStore.setState({ detailChatMode: true })
    useChatStore.setState({ activeProject: '/storybook/deferred', projectSessions: { '/storybook/deferred': {
      ...createDefaultProjectState(), _activeSessionId: 'session', _sessions: { session: createDefaultPerSessionState() } } } })
    return { client: storyClient(state), environmentId: 'node', sessionId: 'session' }
  })
  return (
    <DetailScopeProvider scope={scope}>
      <div data-chat-root className="@container mx-auto w-full space-y-1 p-4" style={{ maxWidth: narrow ? 340 : 720 }}>
        <DesktopReasoning text="" blockDone={!streaming} showContent autoExpand={streaming || undefined} remoteDetails={['think']} />
        <ToolBlock toolName="Bash" toolUseId="bash" input={JSON.stringify({ command: 'bun run test' })} status="complete" remoteDetail="bash" />
        <ToolBlock toolName="Grep" toolUseId="grep" input={JSON.stringify({ pattern: 'greet' })} status="complete" remoteDetail="grep" />
        <ToolBlock toolName="Edit" toolUseId="edit" input={JSON.stringify({ file_path: '/repo/src/greet.ts' })} toolLineDelta={{ added: 1, removed: 1 }} status="complete" remoteDetail="edit" />
        <ToolBlock toolName="Write" toolUseId="write" input={JSON.stringify({ file_path: '/repo/src/note.ts' })} toolLineDelta={{ added: 1, removed: 0 }} status="complete" remoteDetail="write" />
        <CodexCommandBlock item={command} isStreaming={false} />
        <HeaderRows />
        <ChatMessage message={withCodexContent(legacyTurn)} sessionStatus="idle" isLastAssistant />
      </div>
    </DetailScopeProvider>
  )
}

/** Opens every collapsed row, the way a user expands them one by one. */
async function expandAll({ canvasElement }: { canvasElement: HTMLElement }) {
  const headers = '.tool-node > div:first-child, .thinking-node > div:first-child, .subagent-container > button'
  for (const header of canvasElement.querySelectorAll<HTMLElement>(headers)) header.click()
}

const meta: Meta<typeof Scenario> = {
  title: 'Chat/ChatMessage/Remote Deferred Rows',
  component: Scenario,
  parameters: { layout: 'fullscreen' },
}
export default meta
type Story = StoryObj<typeof Scenario>

export const Collapsed: Story = {}
export const Expanded: Story = { play: expandAll }
export const Loading: Story = { args: { state: 'loading' }, play: expandAll }
export const ErrorRetry: Story = { args: { state: 'error' }, play: expandAll }
export const Narrow: Story = { args: { narrow: true }, play: expandAll }
/** A switch to a remote session: settled rows paint their status and summary while no detail has arrived. */
export const HeaderRowsAwaitingDetail: Story = { args: { state: 'loading' } }
/** Live reasoning with auto-expand opens once its detail text arrives. */
export const StreamingAutoExpand: Story = { args: { streaming: true } }
/** Live reasoning whose detail has not arrived stays collapsed instead of showing a loading placeholder. */
export const StreamingAwaitingDetail: Story = { args: { streaming: true, state: 'loading' } }
