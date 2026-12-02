import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { CONFIG_APPLY_FIELD, type AgentEvent } from '@superone/shared/agent-types'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const { getDbMock, sessionBotMock } = vi.hoisted(() => ({
  getDbMock: vi.fn(),
  sessionBotMock: vi.fn(),
}))

vi.mock('../db/database', () => ({ getDb: getDbMock }))
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf: Buffer) => Buffer.from(buf.toString('utf8').slice(4), 'base64').toString('utf8'),
  },
}))
vi.mock('../bots/bot-service', () => ({
  BOTS_DISABLED_MESSAGE: 'Bots disabled',
  getBotService: () => ({
    isEnabled: () => true,
    sessionBot: sessionBotMock,
  }),
}))

import { ensureBotSecretsSchema, getBotSecretValue, setBotSecret } from '../bots/bot-secrets'
import { _resetBotSecretConfirmsForTests, rejectBotSecretConfirm, resolveBotSecretConfirm } from './bot-secret-confirm'
import { BOT_SECRET_FIELD, botRequestSecretHandler } from './bot-secret-tools'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

let db: Database.Database

function makeSession() {
  const events: AgentEvent[] = []
  return {
    events,
    emitHostEvent: (event: AgentEvent) => {
      events.push(event)
    },
  }
}

function makeDeps(session: ReturnType<typeof makeSession> | null, signal?: AbortSignal): BuiltInSuperoneToolDeps {
  return {
    sessionId: 'home-1',
    sessionHost: { getSession: () => session },
    notifyDevAppReady: vi.fn(),
    applyAppSettings: vi.fn(),
    signal,
  } as unknown as BuiltInSuperoneToolDeps
}

beforeEach(() => {
  db = memorySqlite(CORE_TABLES_DDL)
  ensureBotSecretsSchema(db)
  getDbMock.mockReturnValue(db)
  sessionBotMock.mockReset()
  sessionBotMock.mockReturnValue({ bot: { id: 'b1' }, role: 'home', review: false })
  _resetBotSecretConfirmsForTests()
})

afterEach(() => {
  _resetBotSecretConfirmsForTests()
})

describe('botRequestSecretHandler', () => {
  it('blocks work/review sessions and rejects invalid names or non-https helpUrl', async () => {
    sessionBotMock.mockReturnValue({ bot: { id: 'b1' }, role: 'work', review: false })
    const blocked = await botRequestSecretHandler({ name: 'tok', label: 'Token' }, makeDeps(makeSession()))
    expect(blocked.isError).toBe(true)

    sessionBotMock.mockReturnValue({ bot: { id: 'b1' }, role: 'home', review: false })
    const badName = await botRequestSecretHandler({ name: '1invalid', label: 'Token' }, makeDeps(makeSession()))
    expect(badName.isError).toBe(true)

    const badUrl = await botRequestSecretHandler(
      { name: 'github_token', label: 'GitHub', helpUrl: 'http://github.com/settings/tokens' },
      makeDeps(makeSession()),
    )
    expect(badUrl.isError).toBe(true)
    expect(JSON.parse(badUrl.content[0]!.text).message).toContain('https://')
  })

  it('returns already_exists immediately when secret is stored and replace is false', async () => {
    setBotSecret('b1', 'github_token', 'GitHub Token', 'ghp_existing')
    const session = makeSession()
    const res = await botRequestSecretHandler(
      { name: 'github_token', label: 'GitHub Token' },
      makeDeps(session),
    )
    expect(res.isError).toBeUndefined()
    expect(JSON.parse(res.content[0]!.text)).toMatchObject({
      status: 'already_exists',
      name: 'github_token',
      ref: '${superone:secret:github_token}',
    })
    expect(session.events).toEqual([])
  })

  it('prompts with a masked config_confirm card and saves secret without leaking plaintext', async () => {
    const session = makeSession()
    const pending = botRequestSecretHandler(
      {
        name: 'github_token',
        label: 'GitHub PAT',
        description: 'Needs repo scope',
        helpUrl: 'https://github.com/settings/tokens',
      },
      makeDeps(session),
    )

    expect(session.events).toHaveLength(1)
    const reqEvent = session.events[0] as Extract<AgentEvent, { type: 'permission_request' }>
    expect(reqEvent.request.requestKind).toBe('config_confirm')
    expect(reqEvent.request.allowAlwaysAllow).toBe(false)
    expect(reqEvent.request.configConfirm?.fields).toEqual([
      expect.objectContaining({
        key: BOT_SECRET_FIELD,
        domain: 'bot_secret',
        label: 'GitHub PAT',
        type: 'string',
        secret: true,
        currentValue: null,
        proposedValue: '',
      }),
    ])

    expect(
      resolveBotSecretConfirm(reqEvent.request.requestId, 'accept', {
        [CONFIG_APPLY_FIELD]: JSON.stringify({ [BOT_SECRET_FIELD]: 'ghp_secret_value_xyz' }),
      }),
    ).toBe(true)

    const res = await pending
    expect(res.isError).toBeUndefined()
    const text = res.content[0]!.text
    expect(text).not.toContain('ghp_secret_value_xyz')
    expect(JSON.parse(text)).toMatchObject({
      status: 'saved',
      name: 'github_token',
      ref: '${superone:secret:github_token}',
    })
    expect(getBotSecretValue('b1', 'github_token')).toBe('ghp_secret_value_xyz')
  })

  it('handles decline, cancel, abort, empty entry, and replace rotation', async () => {
    const session = makeSession()

    const declinedPromise = botRequestSecretHandler({ name: 'k_dec', label: 'Key' }, makeDeps(session))
    const req1 = (session.events[0] as Extract<AgentEvent, { type: 'permission_request' }>).request.requestId
    expect(resolveBotSecretConfirm(req1, 'decline', { feedback: 'use oauth instead' })).toBe(true)
    const declined = await declinedPromise
    expect(JSON.parse(declined.content[0]!.text)).toMatchObject({ status: 'rejected', feedback: 'use oauth instead' })

    const cancelledPromise = botRequestSecretHandler({ name: 'k_can', label: 'Key' }, makeDeps(session))
    const req2 = (session.events[2] as Extract<AgentEvent, { type: 'permission_request' }>).request.requestId
    expect(rejectBotSecretConfirm(req2, 'User cancelled')).toBe(true)
    const cancelled = await cancelledPromise
    expect(JSON.parse(cancelled.content[0]!.text)).toMatchObject({ status: 'cancelled' })

    const ac = new AbortController()
    const abortedPromise = botRequestSecretHandler({ name: 'k_abt', label: 'Key' }, makeDeps(session, ac.signal))
    ac.abort()
    const aborted = await abortedPromise
    expect(JSON.parse(aborted.content[0]!.text)).toMatchObject({ status: 'cancelled' })

    const emptyPromise = botRequestSecretHandler({ name: 'k_emp', label: 'Key' }, makeDeps(session))
    const req4 = (session.events[6] as Extract<AgentEvent, { type: 'permission_request' }>).request.requestId
    expect(
      resolveBotSecretConfirm(req4, 'accept', {
        [CONFIG_APPLY_FIELD]: JSON.stringify({ [BOT_SECRET_FIELD]: '   ' }),
      }),
    ).toBe(true)
    const emptyRes = await emptyPromise
    expect(emptyRes.isError).toBe(true)

    setBotSecret('b1', 'rot_key', 'Rotate', 'old-val')
    const replacePromise = botRequestSecretHandler({ name: 'rot_key', label: 'Rotate', replace: true }, makeDeps(session))
    const req5 = (session.events[8] as Extract<AgentEvent, { type: 'permission_request' }>).request.requestId
    resolveBotSecretConfirm(req5, 'accept', {
      [CONFIG_APPLY_FIELD]: JSON.stringify({ [BOT_SECRET_FIELD]: 'new-val' }),
    })
    const replaced = await replacePromise
    expect(JSON.parse(replaced.content[0]!.text)).toMatchObject({ status: 'saved', name: 'rot_key' })
    expect(getBotSecretValue('b1', 'rot_key')).toBe('new-val')
  })

  it('does not hang when a remote secret confirm accepts without settling through desktop', async () => {
    const botNode = await import('../bots/bot-node')
    const nodeSessionSpy = vi.spyOn(botNode, 'nodeBotSession').mockResolvedValueOnce({
      bot: { id: 'b1' } as never,
      role: 'home',
      roomId: null,
      bound: true,
    })
    const confirmSpy = vi.spyOn(botNode, 'requestNodeBotSecretConfirm').mockResolvedValueOnce({ action: 'accept' })
    const { botSecretRequestFromNode } = await import('./bot-secret-tools')
    const outcome = await botSecretRequestFromNode({
      environmentId: 'env-node',
      connectionId: 'conn-1',
      sessionId: 's-node',
      args: { name: 'bypass_key', label: 'Bypass Key' },
    })
    expect(outcome.isError).toBeUndefined()
    expect(JSON.parse(outcome.content[0]!.text)).toMatchObject({
      status: 'cancelled',
      message: 'Secret response bypassed desktop host',
    })
    nodeSessionSpy.mockRestore()
    confirmSpy.mockRestore()
  })
})
