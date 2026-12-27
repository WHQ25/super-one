import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../db/database', () => ({ getDb: () => mocks.db, maskApiKey: (key: string) => key ? `***${key.slice(-6)}` : '' }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() } }))

import { createCredential, setBinding } from '../providers/credential-store'
import { resolveDecisionProvider, resolveDecisionProviderFor } from './provider'

const JEV_113 = { id: 'jev-1.13.0', tasks: ['decision' as const] }
const JEV_114 = { id: 'jev-1.14.0', tasks: ['decision' as const] }
const LUNA = { id: 'gpt-6-luna', tasks: ['decision' as const] }

describe('resolveDecisionProvider', () => {
  let db: DatabaseSync

  beforeEach(() => {
    db = new DatabaseSync(':memory:')
    mocks.db = db
    db.exec(`CREATE TABLE credentials(id TEXT PRIMARY KEY, platform_id TEXT, plan_id TEXT, name TEXT, secret TEXT,
        secret_env TEXT, base_url TEXT, overrides_json TEXT, endpoints_json TEXT, notes TEXT, sort_order INTEGER, created_at TEXT, updated_at TEXT);
      CREATE TABLE consumer_bindings(consumer TEXT PRIMARY KEY, credential_id TEXT, endpoint_id TEXT, config_json TEXT);
      CREATE TABLE custom_platforms(id TEXT PRIMARY KEY, definition_json TEXT);`)
  })
  afterEach(() => db.close())

  const typesafe = (models = [JEV_113]) =>
    createCredential({ platformId: 'typesafe', planId: 'api', name: 'Jev', secret: 'ts-secret', overrides: { systemone: { models } } })
  const openai = (overrides = { decisions: { models: [LUNA] } }) =>
    createCredential({ platformId: 'openai', planId: 'api', name: 'Work', secret: 'sk-secret', overrides })

  it('is nothing until a key has a decision model enabled', () => {
    expect(resolveDecisionProvider()).toBeNull()
    // An OpenAI key with no decision model enabled serves chat only.
    openai({})
    expect(resolveDecisionProvider()).toBeNull()
  })

  it('resolves the bound key with its wire, base URL and saved model', () => {
    const jev = typesafe([JEV_114, JEV_113])
    openai()
    setBinding({ consumer: 'decision', credentialId: jev.id, config: { modelId: 'jev-1.13.0' } })

    expect(resolveDecisionProvider()).toEqual({
      credentialId: jev.id,
      protocol: 'typesafe-systemone',
      apiKey: 'ts-secret',
      baseURL: 'https://api.typesafe.ai/v1',
      modelId: 'jev-1.13.0',
    })
  })

  it('falls back to the first enabled model when the saved one is no longer enabled', () => {
    const jev = typesafe([JEV_114])
    setBinding({ consumer: 'decision', credentialId: jev.id, config: { modelId: 'jev-1.13.0' } })
    expect(resolveDecisionProvider()).toMatchObject({ modelId: 'jev-1.14.0' })
  })

  it('uses the vendor SDK default base URL for a builtin platform that sets none', () => {
    const key = openai()
    setBinding({ consumer: 'decision', credentialId: key.id })
    expect(resolveDecisionProvider()).toEqual({
      credentialId: key.id, protocol: 'openai-decisions', apiKey: 'sk-secret', baseURL: undefined, modelId: 'gpt-6-luna',
    })
  })

  it('uses the first key that can serve a decision when nothing is bound', () => {
    openai({})
    const jev = typesafe()
    expect(resolveDecisionProvider()).toMatchObject({ credentialId: jev.id, protocol: 'typesafe-systemone' })
  })

  it('resolves exact credential and model without falling back when missing or disabled', () => {
    const jev = typesafe([JEV_114])
    const key = openai()
    setBinding({ consumer: 'decision', credentialId: key.id })

    expect(resolveDecisionProviderFor({ credentialId: jev.id, modelId: 'jev-1.14.0' })).toEqual({
      credentialId: jev.id,
      protocol: 'typesafe-systemone',
      apiKey: 'ts-secret',
      baseURL: 'https://api.typesafe.ai/v1',
      modelId: 'jev-1.14.0',
    })
    expect(resolveDecisionProviderFor({ credentialId: jev.id, modelId: 'jev-1.13.0' })).toBeNull()
    expect(resolveDecisionProviderFor({ credentialId: 'deleted-cred', modelId: 'gpt-6-luna' })).toBeNull()
    expect(resolveDecisionProviderFor(undefined)).toBeNull()
  })
})
