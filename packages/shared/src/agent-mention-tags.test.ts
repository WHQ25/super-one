import { describe, it, expect } from 'vitest'
import {
  AGENT_TAG_REGEX,
  agentMentionTargetsFromProfiles,
  brandKeyForAgentRef,
  decodeAgentMentionValue,
  decodeAgentRef,
  encodeAgentMentionValue,
  dedupeAgentSlugs,
  encodeAgentRef,
  formatAgentMentionReminder,
  replaceAgentTagsWithMention,
  slugForBrandKey,
  slugifyAgentName,
  wrapAgentMention,
} from './agent-mention-tags'

describe('agent mention refs', () => {
  it('round-trips a plain provider id', () => {
    expect(encodeAgentRef({ providerId: 'codex-base' })).toBe('codex-base')
    expect(decodeAgentRef('codex-base')).toEqual({ providerId: 'codex-base' })
  })

  it('round-trips an ACP provider carrying a secondary agent id', () => {
    const ref = encodeAgentRef({ providerId: 'acp-base', acpAgentId: 'grok-build' })
    expect(ref).toBe('acp-base:grok-build')
    expect(decodeAgentRef(ref)).toEqual({ providerId: 'acp-base', acpAgentId: 'grok-build' })
  })

  it('drops an empty acpAgentId instead of emitting a dangling separator', () => {
    expect(encodeAgentRef({ providerId: 'codex-base', acpAgentId: '  ' })).toBe('codex-base')
  })

  it('returns null for empty or provider-less input', () => {
    expect(decodeAgentRef('')).toBeNull()
    expect(decodeAgentRef('   ')).toBeNull()
    expect(decodeAgentRef(':grok-build')).toBeNull()
  })
})

describe('agent mention slugs', () => {
  it('maps known brand keys to the keyword a user would type', () => {
    expect(slugForBrandKey('codex', 'Codex (Base)').slug).toBe('codex')
    expect(slugForBrandKey('acp-grok', 'Grok').slug).toBe('grok')
    expect(slugForBrandKey('dsh', 'DeepSeek (Base)').slug).toBe('deepseek')
  })

  it('derives a slug for an ACP agent nobody hardcoded', () => {
    expect(slugForBrandKey('acp-zed', 'Zed').slug).toBe('zed')
  })

  it('falls back to the display name when the brand key yields nothing', () => {
    expect(slugForBrandKey('', 'My Run Config').slug).toBe('my-run-config')
  })

  it('strips parenthesised qualifiers so "Codex (Base)" is not @codex-base', () => {
    expect(slugifyAgentName('Codex (Base)')).toBe('codex')
  })

  it('suffixes later duplicates so the first (base) row keeps the plain keyword', () => {
    expect(
      dedupeAgentSlugs([
        { slug: 'codex', id: 'codex-base' },
        { slug: 'codex', id: 'codex-custom' },
        { slug: 'codex', id: 'codex-other' },
      ]),
    ).toEqual([
      { slug: 'codex', id: 'codex-base' },
      { slug: 'codex-2', id: 'codex-custom' },
      { slug: 'codex-3', id: 'codex-other' },
    ])
  })
})

describe('agent mention tags', () => {
  it('renders back to a readable @name for plain-text consumers', () => {
    const text = `hi ${wrapAgentMention('codex-base', 'Codex')} please review`
    expect(replaceAgentTagsWithMention(text)).toBe('hi @Codex please review')
  })

  it('matches a tag whose ref carries the ACP separator', () => {
    const text = wrapAgentMention('acp-base:grok-build', 'Grok')
    const match = new RegExp(AGENT_TAG_REGEX).exec(text)
    expect(match?.[1]).toBe('Grok')
    expect(match?.[2]).toBe('acp-base:grok-build')
  })
})

describe('agent mentions on another machine', () => {
  it('round-trips a chip value with and without an environment', () => {
    expect(encodeAgentMentionValue('acp-base:grok-build', 'env-mbp')).toBe('acp-base:grok-build@env-mbp')
    expect(decodeAgentMentionValue('acp-base:grok-build@env-mbp')).toEqual({ ref: 'acp-base:grok-build', environmentId: 'env-mbp' })
    expect(encodeAgentMentionValue('codex-base')).toBe('codex-base')
    expect(decodeAgentMentionValue('codex-base')).toEqual({ ref: 'codex-base' })
  })

  it('stores the environment in the tag and reads it back, while old tags parse unchanged', () => {
    const remote = wrapAgentMention('claude-base@env-mbp', 'Claude · MBP')
    expect(remote).toBe('<superone-agent><name>Claude · MBP</name><ref>claude-base</ref><environment>env-mbp</environment></superone-agent>')
    const remoteMatch = new RegExp(AGENT_TAG_REGEX).exec(remote)
    expect([remoteMatch?.[1], remoteMatch?.[2], remoteMatch?.[3]]).toEqual(['Claude · MBP', 'claude-base', 'env-mbp'])
    const local = new RegExp(AGENT_TAG_REGEX).exec(wrapAgentMention('claude-base', 'Claude'))
    expect([local?.[2], local?.[3]]).toEqual(['claude-base', undefined])
    expect(replaceAgentTagsWithMention(`ask ${remote}`)).toBe('ask @Claude · MBP')
  })

  it('brands a chip by its agent, not its machine', () => {
    expect(brandKeyForAgentRef('acp-base:grok-build@env-mbp')).toBe(brandKeyForAgentRef('acp-base:grok-build'))
  })

  it('builds targets from a machine\'s profiles, skipping legacy bare-harness duplicates', () => {
    const targets = agentMentionTargetsFromProfiles([
      { id: 'claude-base', name: 'Claude (Base)', harnessId: 'claude' },
      { id: 'claude', name: 'Claude', harnessId: 'claude' },
      { id: 'codex-1', name: 'Reviewer', harnessId: 'codex' },
    ])
    expect(targets.map((target) => [target.ref, target.slug, target.isBase])).toEqual([
      ['claude-base', 'claude', true],
      ['codex-1', 'reviewer', false],
    ])
  })

  it('keeps ACP base rows, whose canonical provider id is the harness id itself', () => {
    const targets = agentMentionTargetsFromProfiles([
      { id: 'acp-grok', name: 'Grok', harnessId: 'acp-grok', acpAgentId: 'grok-build' },
      { id: 'acp-antigravity', name: 'Antigravity', harnessId: 'acp-antigravity', acpAgentId: 'antigravity' },
    ])
    expect(targets.map((target) => [target.providerId, target.slug, target.isBase])).toEqual([
      ['acp-grok', 'grok', true],
      ['acp-antigravity', 'antigravity', true],
    ])
  })
})

describe('agent mention reminder', () => {
  it('is empty when nothing was mentioned', () => {
    expect(formatAgentMentionReminder([])).toBe('')
  })

  it('pins the agent id and forbids re-deriving it', () => {
    const out = formatAgentMentionReminder([{ displayName: 'Codex', value: 'codex-base' }])
    expect(out).toContain('- "Codex" → agentId "codex-base"')
    expect(out).toContain('do NOT call session_collab_list_agents')
    expect(out).toContain('<superone-agent-reminder>')
    expect(out).not.toContain('environment')
  })

  it('lists one line per provider and machine, and maps the legacy ACP row to its harness', () => {
    const out = formatAgentMentionReminder([
      { displayName: 'Codex', value: 'codex-base' },
      { displayName: 'Codex', value: 'codex-base' },
      { displayName: 'Codex · MBP', value: 'codex-base@env-mbp' },
      { displayName: 'Grok', value: 'acp-base:grok-build' },
    ])
    expect(out.match(/→ agentId/g)).toHaveLength(3)
    expect(out).toContain('- "Codex · MBP" → agentId "codex-base", environment "env-mbp"')
    expect(out).toContain('- "Grok" → agentId "acp-grok"')
    expect(out).toContain('pass it as that launch\'s environment')
  })
})
