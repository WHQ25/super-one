import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HarnessCatalogReader } from '@superone/runtime/harness'
import { fakeAcpAgent } from '@superone/acp/testing/fake-acp-agent'

const agentRef = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('@superone/acp/testing/fake-acp-agent').fakeAcpAgent> }))

// The real resident runner and node host, with the agent process swapped for an in-process one.
vi.mock('@superone/acp/resident-runner', async (importOriginal) => {
  const real = await importOriginal<typeof import('@superone/acp/resident-runner')>()
  return {
    ...real,
    createResidentAcpTurnRunner: (opts: Parameters<typeof real.createResidentAcpTurnRunner>[0]) =>
      real.createResidentAcpTurnRunner({ ...opts, streamFactory: () => agentRef.current!.streamFactory() }),
  }
})

import { createAcpOpenCodeProductionRouter } from './harness-runners'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function grokCatalog(): HarnessCatalogReader {
  const dir = mkdtempSync(join(tmpdir(), 'grok-router-'))
  dirs.push(dir)
  const command = join(dir, 'grok')
  writeFileSync(command, '#!/bin/sh\nexit 0\n')
  chmodSync(command, 0o755)
  return {
    get: () => ({ id: 'acp-grok', runtimeSource: 'external', enabled: true, state: 'ready', command, requiresAuth: false }),
    getExternalLaunchConfig: () => ({ command, args: ['agent', 'stdio'] }),
  }
}

describe('node ACP production router', () => {
  it('keeps one Grok process across turns and attaches the SuperOne MCP server', async () => {
    agentRef.current = fakeAcpAgent()
    const router = createAcpOpenCodeProductionRouter({
      harnesses: grokCatalog(),
      resolveProjectPath: () => tmpdir(),
      getAcpSuperoneMcp: (sessionId) => ({ url: 'http://127.0.0.1:9/mcp', headers: { 'x-superone-session': sessionId } }),
    })
    const session = { sessionId: 's1', projectId: 'p', harnessId: 'acp-grok', providerResume: null }
    const turn = () => router({
      session, text: 'hi', onDelta: () => {}, onAgentEvent: () => {}, signal: new AbortController().signal,
    } as never)
    await turn()
    await turn()
    expect(agentRef.current.state.processes).toBe(1)
    expect(agentRef.current.state.prompts).toHaveLength(2)
    expect(agentRef.current.state.newSessions[0]?.mcpServers).toEqual([
      expect.objectContaining({ name: 'superone', type: 'http', url: 'http://127.0.0.1:9/mcp' }),
    ])
    expect(router.listActiveRuntimes?.()).toEqual([expect.objectContaining({ sessionId: 's1', busy: false })])
    await router.disposeAll?.()
  })
})
