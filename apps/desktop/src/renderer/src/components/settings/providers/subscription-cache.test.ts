/** @vitest-environment jsdom */

import { beforeEach, describe, expect, it } from 'vitest'
import { resetSubscriptionCache, claude, codex, antigravity, grok, cursor } from '@/subscriptions/registry'

describe('subscription-cache persistence', () => {
  beforeEach(() => {
    resetSubscriptionCache()
  })

  it('persists basic subscription summaries to localStorage and rehydrates on cold start', () => {
    claude.publish('local', [
      { credentialDir: null, loggedIn: true, isDefault: true, email: 'c@example.com', identityKey: 'c', orgId: 'o', orgName: null, subscriptionType: 'max', projectsDirectory: null },
    ])
    codex.publish('local', [
      { id: 'codex-1', signedIn: true, isDefault: true, email: 'gpt@example.com', planType: 'plus', authMode: 'chatgpt', requiresOpenaiAuth: true },
    ])
    antigravity.publish('local', {
      runtimeAvailable: true,
      defaultAccountId: 'cli',
      accounts: [
        { id: 'cli', authMethod: 'oauth-personal', signedIn: true, isDefault: true, isCliDefault: true, email: 'ag@example.com', hasApiKey: false },
      ],
      activeLogin: { accountId: 'cli', loginId: 'l1', status: 'waiting', authMethod: 'oauth-personal', mode: 'code', authUrl: 'https://example.com' },
      error: 'transient',
    })
    grok.publish('local', { status: 'signed_in', email: 'grok@example.com', method: 'oauth' }, true)
    cursor.publish('local', { configured: true, apiKeyName: 'desktop', userEmail: null })

    resetSubscriptionCache(false)
    expect(claude.current('local').data).toHaveLength(1)
    expect(codex.current('local').data).toHaveLength(1)
    expect(claude.current('local').live).toBe(false)
    const hydrated = { antigravity: antigravity.current('local').data, grok: grok.current('local').data, cursor: cursor.current('local').data }
    expect(hydrated.antigravity).toEqual({
      runtimeAvailable: true,
      defaultAccountId: 'cli',
      accounts: [
        { id: 'cli', authMethod: 'oauth-personal', signedIn: true, isDefault: true, isCliDefault: true, email: 'ag@example.com', hasApiKey: false },
      ],
    })
    expect(hydrated.grok).toEqual({ status: 'signed_in', email: 'grok@example.com', method: 'oauth' })
    expect(hydrated.cursor).toEqual({ configured: true, apiKeyName: 'desktop', userEmail: null })
  })

  it('never overwrites persisted Grok status with transient login or error states', () => {
    grok.publish('local', { status: 'signed_in', email: 'grok@example.com' }, true)
    grok.publish('local', { status: 'waiting', loginId: 'l1', authUrl: 'https://grok.com/login' })
    grok.publish('local', { status: 'error', error: 'timeout' })

    resetSubscriptionCache(false)
    expect(grok.current('local').data).toEqual({ status: 'signed_in', email: 'grok@example.com' })
  })

  it('recovers cleanly from malformed localStorage data', () => {
    localStorage.setItem(claude.storageKey('local'), '{not-valid-json')
    localStorage.setItem(codex.storageKey('local'), JSON.stringify({ at: Date.now(), data: [null, {}] }))
    expect(claude.current('local').data).toBeUndefined()
    expect(codex.current('local').data).toEqual([])
  })

  it('expires old summaries and drops unexpected account fields', () => {
    localStorage.setItem(codex.storageKey('local'), JSON.stringify({ at: 1, data: [{ id: 'cli', signedIn: true }] }))
    expect(codex.current('local').data).toBeUndefined()
    const account = { id: 'cli', signedIn: true, isDefault: true, email: null, authMode: null, planType: null, requiresOpenaiAuth: true, secret: 'private' }
    codex.publish('local', [account])
    expect(localStorage.getItem(codex.storageKey('local'))).not.toContain('private')
  })
})
