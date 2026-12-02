import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ClaudeQueryFn } from '@superone/claude'
import { EventLog, SessionRuntime, createSqliteSessionStore } from '@superone/runtime/session'
import { claudeAccountProviderId } from '@superone/shared/agent-types'
import { describe, expect, it, vi } from 'vitest'
import { openNodeDatabase } from '../db/database'
import { listNodeClaudeAccounts, nodeClaudeProbeProviderId, nodeDefaultClaudeProviderId, setNodeDefaultClaudeAccount } from './claude-accounts'
import { createNodeClaudeTurnRunner } from './claude-turn-runner'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    execFileSync: (file: string, ...args: unknown[]) => {
      if (file === 'security') throw new Error('No fixture keychain')
      return Reflect.apply(actual.execFileSync, null, [file, ...args])
    },
  }
})

describe('node Claude subscription routing', () => {
  it('uses the stored default for new sessions and preserves each session’s account', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'node-claude-subscriptions-'))
    const first = join(dir, 'claude-accounts', 'first')
    const second = join(dir, 'claude-accounts', 'second')
    const signedOut = join(dir, 'claude-accounts', 'signed-out')
    const outside = join(dir, 'outside')
    for (const path of [first, second, signedOut, outside]) mkdirSync(path, { recursive: true })
    for (const path of [first, second, outside]) {
      writeFileSync(join(path, '.credentials.json'), JSON.stringify({
        claudeAiOauth: { accessToken: 'fixture-token', scopes: ['user:inference'] },
      }))
    }
    const binaryPath = join(dir, 'claude')
    writeFileSync(binaryPath, '#!/bin/sh\n')
    vi.stubEnv('SUPERONE_HOME', dir)
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, 'ambient'))
    vi.stubEnv('CLAUDE_SECURESTORAGE_CONFIG_DIR', join(dir, 'ambient'))
    const query = (({ prompt }) => (async function* () {
      for await (const _ of prompt as AsyncIterable<SDKUserMessage>) {
        yield { type: 'result', subtype: 'success', session_id: 'sdk-session', result: 'done' } as SDKMessage
      }
    })()) as ClaudeQueryFn
    const queryFn = vi.fn(query)
    const runner = createNodeClaudeTurnRunner({
      binaryPath,
      resolveProjectPath: () => dir,
      queryFn,
      env: { ANTHROPIC_API_KEY: 'inherited-key', CLAUDE_CODE_OAUTH_TOKEN: 'inherited-token' },
      mcpMergeMode: 'host-action-only',
    })
    const db = openNodeDatabase(join(dir, 'state.sqlite'))
    const runtime = new SessionRuntime(createSqliteSessionStore(db), new EventLog(db, 'node'), { assertValid: () => {} }, 'node', runner, {
      defaultApiProviderId: () => nodeDefaultClaudeProviderId(),
      runtimeReaperIntervalMs: 0,
    })
    const send = (sessionId: string) => runtime.send({
      sessionId, text: 'test', client: { clientSessionId: 'controller' }, leaseId: 'lease', generation: '1',
    })

    try {
      await setNodeDefaultClaudeAccount(first)
      const original = runtime.create({ projectId: 'p', harnessId: 'claude' })
      await setNodeDefaultClaudeAccount(second)
      const newer = runtime.create({ projectId: 'p', harnessId: 'claude' })
      expect((await listNodeClaudeAccounts()).find((account) => account.isDefault)?.credentialDir).toBe(second)
      expect(original.apiProviderId).toBe(claudeAccountProviderId(first))
      expect(newer.apiProviderId).toBe(claudeAccountProviderId(second))
      expect(nodeClaudeProbeProviderId(null)).toBe(newer.apiProviderId)

      await send(original.sessionId)
      await vi.waitFor(() => expect(runtime.get(original.sessionId)?.status).toBe('idle'))
      await send(newer.sessionId)
      await vi.waitFor(() => expect(runtime.get(newer.sessionId)?.status).toBe('idle'))
      expect(queryFn.mock.calls.map(([{ options }]) => options?.env)).toEqual([first, second].map((path) => expect.objectContaining({
        CLAUDE_CONFIG_DIR: path,
        CLAUDE_SECURESTORAGE_CONFIG_DIR: path,
        ANTHROPIC_API_KEY: '',
        CLAUDE_CODE_OAUTH_TOKEN: '',
      })))

      runtime.patchSettings(original.sessionId, { apiProviderId: newer.apiProviderId })
      await send(original.sessionId)
      await vi.waitFor(() => expect(runtime.get(original.sessionId)?.status).toBe('idle'))
      expect(queryFn.mock.calls[2][0].options?.env?.CLAUDE_CONFIG_DIR).toBe(second)

      await expect(setNodeDefaultClaudeAccount(signedOut)).rejects.toThrow(/sign in/i)
      await expect(setNodeDefaultClaudeAccount(outside)).rejects.toThrow(/unknown Claude account/i)
      expect(() => nodeClaudeProbeProviderId(claudeAccountProviderId(outside))).toThrow(/unknown Claude account/i)
      for (const [path, issue] of [[signedOut, /sign in/i], [outside, /unknown Claude account/i]] as const) {
        await expect(runner({
          session: { ...newer, sessionId: path, apiProviderId: claudeAccountProviderId(path) },
          text: 'test',
          onDelta: () => {},
          signal: new AbortController().signal,
        })).rejects.toThrow(issue)
      }
      expect(queryFn).toHaveBeenCalledTimes(3)
      expect(nodeDefaultClaudeProviderId()).toBe(claudeAccountProviderId(second))
    } finally {
      await runner.disposeAll!()
      await runtime.dispose()
      db.close()
      vi.unstubAllEnvs()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
