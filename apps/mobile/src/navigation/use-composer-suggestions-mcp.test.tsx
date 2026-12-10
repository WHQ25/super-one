import { expect, jest, test } from '@jest/globals'
import { act, renderHook, waitFor } from '@testing-library/react-native'
import type { RelayClient } from '@superone/relay-client'
import type { ChatRuntime } from '../runtime'
import { useComposerSuggestions } from './use-composer-suggestions'
import { resolveTestProject } from '../project-rpc.test-fixtures'

type Payload = { query?: string; sessionId?: string }

/** `declared`: the host's descriptor methods; absent, the descriptor is unreadable. */
function hostClient(declared?: string[]) {
  return {
    resolveProject: resolveTestProject,
    rpc: jest.fn(async (method: string, _payload: Payload) => method === 'mcp.searchMentions'
      ? { sources: [{ server: 'bits', tool: 'search_parts', title: 'Bits CAD', items: [{ uri: 'cad://parts/hex-bolt', label: 'Hex bolt' }] }] }
      : method === 'environment.descriptor' && declared ? { capabilities: { methods: declared } } : {}),
  }
}

async function mount(client: ReturnType<typeof hostClient>, sessionId: string | null) {
  const runtimeRef = { current: null as ChatRuntime | null }
  const clientRef = { current: client as unknown as RelayClient }
  const store = { get: async () => null, set: async () => {} }
  return await renderHook(() => useComposerSuggestions(runtimeRef, `device:/work/app:${sessionId}:claude`, {
    client: clientRef, connected: true, projectPath: '/work/app', provider: 'claude', sessionId, iconStore: store,
  }))
}

const mcpRequests = (client: ReturnType<typeof hostClient>) =>
  client.rpc.mock.calls.filter(([method]) => method === 'mcp.searchMentions').map(([, payload]) => payload)

test("asks the session's servers and lists what they answer", async () => {
  const client = hostClient()
  const { result } = await mount(client, 'session-1')
  await act(async () => { result.current.update('@hex') })
  await waitFor(() => expect(result.current.mentionRows.some((row) => row.item.kind === 'mcp-resource')).toBe(true))
  expect(mcpRequests(client).at(-1)).toMatchObject({ sessionId: 'session-1', query: 'hex' })
  expect(result.current.mcpMentions?.sources.map((source) => source.title)).toEqual(['Bits CAD'])
})

test('asks no server before a session exists or inside a portal', async () => {
  const landing = hostClient()
  const { result } = await mount(landing, null)
  await act(async () => { result.current.update('@hex') })
  const open = hostClient()
  const session = await mount(open, 'session-1')
  await act(async () => { session.result.current.update('@session ') })
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(mcpRequests(landing)).toEqual([])
  expect(mcpRequests(open)).toEqual([])
  expect(result.current.mcpMentions).toEqual(expect.objectContaining({ sources: [] }))
})

test('asks a host that declares MCP mention search and skips one that does not', async () => {
  const desktop = hostClient(['mcp.searchMentions'])
  const declared = await mount(desktop, 'session-1')
  await act(async () => { declared.result.current.update('@hex') })
  await waitFor(() => expect(mcpRequests(desktop)).toHaveLength(1))
  const node = hostClient(['workspace.searchMentions'])
  const { result } = await mount(node, 'session-1')
  await act(async () => { result.current.update('@hex') })
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(mcpRequests(node)).toEqual([])
  expect(result.current.mentionRows.some((row) => row.item.kind === 'mcp-resource')).toBe(false)
})
