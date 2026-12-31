import { describe, expect, it } from 'vitest'
import {
  BOT_SPEC_VERSION,
  botPermissionMode,
  botDigestBlock,
  botFoldedMessageIds,
  botRepositoryKey,
  botSystemPrompt,
  capPromptFile,
  botRuntimeOnHarness,
  botSlug,
  botSpecWidenings,
  diffBotSpecs,
  formatUnreadCount,
  parseBotSpec,
  readBotSpec,
  uniqueSlug,
  type BotSpec,
} from './bot'

const base: BotSpec = {
  version: BOT_SPEC_VERSION,
  name: 'CI Watcher',
  description: 'Watches CI and reports failures.',
  runtime: { harnessId: 'claude' },
  computer: { kind: 'host' },
}

describe('parseBotSpec', () => {
  it('accepts a minimal definition and defaults the computer to this machine', () => {
    const { computer: _computer, ...raw } = base
    const parsed = parseBotSpec(raw)
    expect(parsed).toEqual({ ok: true, value: base })
  })

  it('trims text and keeps avatar, runtime and projects', () => {
    const parsed = parseBotSpec({
      ...base,
      name: '  Release  ',
      avatar: { emoji: '🚀', color: '#112233' },
      runtime: { harnessId: 'codex', model: ' gpt-5 ', permissionMode: 'auto', options: { fastMode: true } },
      projects: [{ remote: 'git@github.com:a/b.git', path: '/src/b' }, { remote: 'dup', path: '/src/b' }],
    })
    expect(parsed.ok && parsed.value).toEqual({
      ...base,
      name: 'Release',
      avatar: { emoji: '🚀', color: '#112233' },
      runtime: { harnessId: 'codex', model: 'gpt-5', permissionMode: 'auto', options: { fastMode: true } },
      projects: [{ remote: 'git@github.com:a/b.git', path: '/src/b' }],
    })
  })

  it('accepts preset and color avatar without emoji', () => {
    const parsed = parseBotSpec({
      ...base,
      avatar: { preset: 'catbot', color: '#ec4899' },
    })
    expect(parsed).toEqual({
      ok: true,
      value: {
        ...base,
        avatar: { preset: 'catbot', color: '#ec4899' },
      },
    })
  })

  it('allows omitted or blank description and defaults to empty string', () => {
    const { description: _omitted, ...withoutDesc } = base
    expect(parseBotSpec(withoutDesc)).toEqual({ ok: true, value: { ...base, description: '' } })
    expect(parseBotSpec({ ...base, description: '   ' })).toEqual({ ok: true, value: { ...base, description: '' } })
  })

  it.each([
    [{ ...base, version: 2 }, 'bot.version must be 1.'],
    [{ ...base, extra: 1 }, 'bot has unknown field(s): extra.'],
    [{ ...base, name: '' }, 'name must be a non-empty string.'],
    [{ ...base, description: 123 }, 'description must be a string.'],
    [{ ...base, runtime: { harnessId: 'nope' } }, 'runtime.harnessId must be one of'],
    [{ ...base, runtime: { harnessId: 'opencode', permissionMode: 'auto' } }, 'not supported by opencode'],
    [{ ...base, runtime: { harnessId: 'codex', permissionMode: 'plan' } }, 'is not a codex mode'],
    [{ ...base, runtime: { harnessId: 'claude', options: { fastMode: true } } }, 'is not a claude setting'],
    [{ ...base, computer: { kind: 'sandbox' } }, 'computer.environmentId is required'],
    [{ ...base, projects: [{ remote: 'r', path: 'relative' }] }, 'must be absolute'],
    [{ ...base, avatar: { emoji: 'not one emoji' } }, 'avatar.emoji must be one emoji.'],
    [{ ...base, avatar: { preset: 'invalid' } }, 'avatar.preset must be one of'],
    [{ ...base, avatar: { color: 'red' } }, 'avatar.color must be a #rrggbb color.'],
    [{ ...base, avatar: {} }, 'avatar must specify preset, emoji, or color.'],
  ])('rejects %j', (raw, message) => {
    const parsed = parseBotSpec(raw)
    expect(parsed.ok).toBe(false)
    expect(!parsed.ok && parsed.error).toContain(message)
  })

  it('reads a stored definition and returns null for a broken one', () => {
    expect(readBotSpec(JSON.stringify(base))).toEqual(base)
    expect(readBotSpec('{')).toBeNull()
    expect(readBotSpec(null)).toBeNull()
  })
})

describe('permission defaults', () => {
  it('starts in auto where the harness offers it and in the harness default elsewhere', () => {
    expect(botPermissionMode({ harnessId: 'claude' })).toBe('auto')
    expect(botPermissionMode({ harnessId: 'codex' })).toBe('auto')
    expect(botPermissionMode({ harnessId: 'acp-grok' })).toBe('auto')
    expect(botPermissionMode({ harnessId: 'acp-antigravity' })).toBe('auto')
    expect(botPermissionMode({ harnessId: 'cursor' })).toBeUndefined()
    expect(botPermissionMode({ harnessId: 'dsh' })).toBeUndefined()
    expect(botPermissionMode({ harnessId: 'opencode' })).toBeUndefined()
    expect(botPermissionMode({ harnessId: 'claude', permissionMode: 'plan' })).toBe('plan')
  })
})

describe('botSpecWidenings', () => {
  it('flags a new repository, a different computer and a higher mode', () => {
    const after: BotSpec = {
      ...base,
      runtime: { harnessId: 'claude', permissionMode: 'bypassPermissions' },
      computer: { kind: 'remote', environmentId: 'env-1' },
      projects: [{ remote: 'git@x:a/b.git', path: '/b' }],
    }
    expect(botSpecWidenings(base, after)).toEqual(['projects', 'computer', 'permissionMode'])
  })

  it('does not flag a narrower change', () => {
    const before: BotSpec = { ...base, runtime: { harnessId: 'claude', sandboxMode: 'off' }, projects: [{ remote: 'R', path: '/b' }, { remote: 'x', path: '/x' }] }
    const after: BotSpec = { ...base, runtime: { harnessId: 'claude', permissionMode: 'plan', sandboxMode: 'on' }, projects: [{ remote: 'r', path: '/b' }] }
    expect(botSpecWidenings(before, after)).toEqual([])
  })

  it('flags the same repository at another path, and a sandbox that is switched off', () => {
    const before: BotSpec = { ...base, runtime: { harnessId: 'claude', sandboxMode: 'on' }, projects: [{ remote: 'r', path: '/src/app' }] }
    // The path is what the bot is given: the same remote pointed at `/` is a new grant.
    expect(botSpecWidenings(before, { ...before, projects: [{ remote: 'r', path: '/' }] })).toEqual(['projects'])
    expect(botSpecWidenings(before, { ...before, runtime: { harnessId: 'claude', sandboxMode: 'off' } })).toEqual(['sandboxMode'])
    expect(botSpecWidenings(before, { ...before, runtime: { harnessId: 'claude' } })).toEqual(['sandboxMode'])
    // A path change is a change: the update is not "nothing changed".
    expect(diffBotSpecs(before, { ...before, projects: [{ remote: 'r', path: '/' }] })).toEqual([{ field: 'projects', from: 'r (/src/app)', to: 'r (/)' }])
  })

  it('on create flags repositories, a non-host computer and bypassPermissions', () => {
    expect(botSpecWidenings(null, base)).toEqual([])
    expect(botSpecWidenings(null, { ...base, runtime: { harnessId: 'claude', permissionMode: 'bypassPermissions' }, projects: [{ remote: 'r', path: '/r' }] }))
      .toEqual(['projects', 'permissionMode'])
  })
})

describe('diffBotSpecs', () => {
  it('lists changed fields with their values', () => {
    expect(diffBotSpecs(base, { ...base, name: 'New', runtime: { harnessId: 'codex' }, avatar: { preset: 'orb', color: '#0ea5e9' } })).toEqual([
      { field: 'name', from: 'CI Watcher', to: 'New' },
      { field: 'avatar', to: 'orb #0ea5e9' },
      { field: 'harnessId', from: 'claude', to: 'codex' },
    ])
  })

  it('parses, validates, diffs, and preserves decisionModel across harness switches', () => {
    const withDecision = { ...base, decisionModel: { credentialId: 'cred-1', modelId: 'jev-1.14.0' } }
    expect(parseBotSpec(withDecision)).toEqual({ ok: true, value: withDecision })
    expect(parseBotSpec({ ...base, decisionModel: { credentialId: 'cred-1' } }).ok).toBe(false)
    expect(parseBotSpec({ ...base, decisionModel: { credentialId: 'cred-1', modelId: 'm', extra: true } }).ok).toBe(false)
    expect(diffBotSpecs(base, withDecision)).toEqual([
      { field: 'decisionModel', to: 'cred-1:jev-1.14.0' },
    ])
  })

  it('parses and deduplicates multiple System One decisionModels', () => {
    const spec = {
      ...base,
      decisionModel: { credentialId: 'cred-1', modelId: 'jev-1.14.0' },
      decisionModels: [
        { credentialId: 'cred-1', modelId: 'jev-1.14.0' },
        { credentialId: 'cred-2', modelId: 'jev-1.15.0' },
        { credentialId: 'cred-2', modelId: 'jev-1.15.0' },
      ],
    }
    expect(parseBotSpec(spec)).toEqual({
      ok: true,
      value: {
        ...base,
        decisionModel: { credentialId: 'cred-1', modelId: 'jev-1.14.0' },
        decisionModels: [{ credentialId: 'cred-2', modelId: 'jev-1.15.0' }],
      },
    })
    expect(parseBotSpec({ ...base, decisionModels: [{ credentialId: 'cred-1' }] }).ok).toBe(false)
  })

  it('parses codex serviceTier on default and named runtimes and rejects it for other harnesses', () => {
    const spec = {
      ...base,
      runtime: { harnessId: 'codex' as const, model: 'gpt-6.3-astra', effort: 'persistent', options: { fastMode: true }, serviceTier: 'ultrafast' },
      runtimes: [
        { id: 'rt-1', label: 'Codex Fast', harnessId: 'codex' as const, model: 'gpt-6.3-astra', options: { fastMode: true }, serviceTier: 'priority' },
      ],
    }
    expect(parseBotSpec(spec)).toEqual({ ok: true, value: spec })
    expect(parseBotSpec({ ...base, runtime: { harnessId: 'claude', serviceTier: 'priority' } }).ok).toBe(false)
    expect(parseBotSpec({ ...base, runtimes: [{ id: 'rt-1', label: 'Claude', harnessId: 'claude', serviceTier: 'priority' }] }).ok).toBe(false)
  })
})

describe('a bot\'s browser profile', () => {
  it('names a profile that is the bot\'s alone and survives the partition helpers', async () => {
    const { botBrowserProfileId, isBotBrowserProfileId } = await import('./bot')
    const { browserPartitionForProfile, parseBrowserPartition } = await import('./agent-types')
    const id = botBrowserProfileId('0b9f3a6e-2c1d-4e5f-8a7b-9c0d1e2f3a4b')
    expect(id).toBe('bot-0b9f3a6e-2c1d-4e5f-8a7b-9c0d1e2f3a4b')
    // The id the browser's own check accepts, with its hyphens.
    expect(id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    expect(isBotBrowserProfileId(id)).toBe(true)
    // The user's profiles are `default` or eight hex characters.
    for (const users of ['default', 'a1b2c3d4', '', null, undefined]) expect(isBotBrowserProfileId(users)).toBe(false)
    // Its partition, and the one for a node's localhost, lead back to the same profile.
    expect(browserPartitionForProfile(id)).toBe(`persist:browser-${id}`)
    expect(parseBrowserPartition(browserPartitionForProfile(id))).toEqual({ profileId: id, loopbackConnectionId: null })
    expect(parseBrowserPartition(browserPartitionForProfile(id, 'conn-1'))).toEqual({ profileId: id, loopbackConnectionId: 'conn-1' })
  })
})

describe('helpers', () => {
  it('slugs names', () => {
    expect(botSlug('CI Watcher!')).toBe('ci-watcher')
    expect(botSlug('助手')).toBe('bot')
  })

  it('keeps slugs unique within their length', () => {
    const taken = new Set(['bot', 'bot-2', 'x'.repeat(32)])
    const isTaken = (slug: string) => taken.has(slug)
    expect(uniqueSlug('docs', isTaken)).toBe('docs')
    expect(uniqueSlug('bot', isTaken)).toBe('bot-3')
    expect(uniqueSlug('x'.repeat(32), isTaken)).toBe(`${'x'.repeat(30)}-2`)
    expect(botSlug('修复登录', 'work')).toBe('work')
  })

  it('never widens the permission mode when a bot moves to another harness', () => {
    // Carried when the new harness offers it.
    expect(botRuntimeOnHarness({ harnessId: 'claude', model: 'opus', effort: 'high', permissionMode: 'default', sandboxMode: 'on' }, { harnessId: 'codex' }))
      .toEqual({ harnessId: 'codex', permissionMode: 'default' })
    // Not offered: the most permissive mode that allows no more (acceptEdits → default), not the new default (auto).
    expect(botRuntimeOnHarness({ harnessId: 'claude', permissionMode: 'acceptEdits' }, { harnessId: 'codex' })).toEqual({ harnessId: 'codex', permissionMode: 'default' })
    expect(botRuntimeOnHarness({ harnessId: 'claude', permissionMode: 'plan' }, { harnessId: 'cursor' })).toEqual({ harnessId: 'cursor', permissionMode: 'plan', })
    // The implicit default (auto) stays implicit where the new harness has it too.
    expect(botRuntimeOnHarness({ harnessId: 'claude' }, { harnessId: 'acp-grok', acpAgentId: 'grok' })).toEqual({ harnessId: 'acp-grok', acpAgentId: 'grok' })
    expect(botRuntimeOnHarness({ harnessId: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'on' }, { harnessId: 'cursor' }))
      .toEqual({ harnessId: 'cursor', permissionMode: 'bypassPermissions', sandboxMode: 'on' })
    // The same harness keeps everything.
    expect(botRuntimeOnHarness({ harnessId: 'claude', model: 'opus' }, { harnessId: 'claude' })).toEqual({ harnessId: 'claude', model: 'opus' })
  })

  it('formats unread counts', () => {
    expect(formatUnreadCount(1)).toBe('1')
    expect(formatUnreadCount(12)).toBe('12')
    expect(formatUnreadCount(100)).toBe('99+')
  })
})

describe('botSystemPrompt', () => {
  const input = {
    spec: { name: 'Ops', description: 'Keeps CI green.' },
    isMain: false,
    role: 'home' as const,
    homePath: '/b/1',
    soulPath: '/b/1/SOUL.md',
    userPath: '/b/shared/USER.md',
    memoryPath: '/b/1/memory',
  }

  it('composes soul, user, machine, protocol and index in order', () => {
    const prompt = botSystemPrompt({
      ...input,
      machinePath: '/b/machines/host/MACHINE.md',
      soul: 'I am calm.',
      user: 'Always reply in English.',
      machine: '- Harnesses: claude, codex',
      index: '- a.md — A',
    })
    expect(prompt.indexOf('You are "Ops"')).toBeLessThan(prompt.indexOf('<soul>'))
    expect(prompt.indexOf('<soul>')).toBeLessThan(prompt.indexOf('<user>'))
    expect(prompt.indexOf('<user>')).toBeLessThan(prompt.indexOf('<machine>'))
    expect(prompt.indexOf('<machine>')).toBeLessThan(prompt.indexOf('<memory-index>'))
    expect(prompt).toContain('/b/machines/host/MACHINE.md: facts and preferences specific to this computer')
    expect(prompt).toContain('Never create CLAUDE.md or AGENTS.md')
    expect(prompt).toContain('open in `~`')
    expect(prompt).toContain('```bash')
    expect(prompt).toContain('<superone-bot-home>')
    expect(prompt).toContain('Use `bot_home_post` for every message intended for the user')
    expect(prompt).toContain('stay private')
    expect(prompt).not.toMatch(/widget_show|session_suggest_task/)
    expect(prompt).toContain('@native/ui/media-gallery')
    expect(prompt).toContain('@native/ui/files-previewer')
    expect(prompt).not.toContain('main bot')
  })

  it('names the management tools for the main bot only and leaves out empty files', () => {
    const prompt = botSystemPrompt({ ...input, isMain: true, machinePath: '/b/machines/host/MACHINE.md', machine: '   ' })
    expect(prompt).toContain('bot_apply')
    expect(prompt).not.toContain('<soul>')
    expect(prompt).not.toContain('<machine>')
    expect(prompt).not.toContain('<memory-index>')
  })

  it('caps a long file around a marker that names it', () => {
    const capped = capPromptFile('a'.repeat(100) + 'b'.repeat(100), 120, '/x/SOUL.md')
    expect(capped.length).toBeLessThanOrEqual(120)
    expect(capped.startsWith('a')).toBe(true)
    expect(capped.endsWith('b')).toBe(true)
    expect(capped).toContain('Read /x/SOUL.md')
    expect(capPromptFile('short', 120, '/x')).toBe('short')
  })
})

describe('botRepositoryKey', () => {
  it('keys a repository by its identity, not its URL form', () => {
    expect(botRepositoryKey('git@github.com:Acme/App.git')).toBe(botRepositoryKey('https://github.com/acme/app'))
    expect(botRepositoryKey('git@github.com:acme/app.git')).toMatch(/^github.com-acme-app-[0-9a-f]{8}$/)
    expect(botRepositoryKey('git@github.com:acme/app.git')).not.toBe(botRepositoryKey('git@github.com:acme/api.git'))
  })
})

describe('heartbeat folding and digests', () => {
  it('folds only the replies of quiet heartbeats', () => {
    const folded = botFoldedMessageIds([
      { metadata: { botNotice: { kind: 'heartbeat', botId: 'b', automationId: 'a', name: 'HB', quiet: true, replyMessageIds: ['r1', 'r2'] } } },
      { metadata: { botNotice: { kind: 'heartbeat', botId: 'b', automationId: 'a', name: 'HB', quiet: false, replyMessageIds: ['r3'] } } },
      {},
    ])
    expect([...folded]).toEqual(['r1', 'r2'])
  })

  it('formats pending digests as data, or nothing', () => {
    expect(botDigestBlock([])).toBeUndefined()
    expect(botDigestBlock([{ status: 'completed', name: 'Nightly', runSessionId: 's1', summary: 'All green.' }]))
      .toContain('- [completed] Nightly (session s1): All green.')
  })

  it('includes user emoji reactions with sentiment tiers in botReviewPrompt when provided', async () => {
    const { botReviewPrompt } = await import('./bot')
    const prompt = botReviewPrompt({
      memoryPath: '/bots/main/memory',
      userPath: '/bots/shared/USER.md',
      machinePath: '/bots/machines/host/MACHINE.md',
      reason: 'turns',
      reactions: [
        { emoji: '🎉', messageExcerpt: 'Concise bullet list', createdAt: '2026-01-01T00:00:00Z' },
        { emoji: '❌', messageExcerpt: 'Wrong file path', createdAt: '2026-01-01T00:01:00Z' },
      ],
    })
    expect(prompt).toContain('/bots/machines/host/MACHINE.md')
    expect(prompt).toContain('Machine-specific facts or preferences')
    expect(prompt).toContain('<user-reactions>')
    expect(prompt).toContain('- 🎉 [positive: perfect] on: "Concise bullet list"')
    expect(prompt).toContain('- ❌ [negative: completely wrong] on: "Wrong file path"')
    expect(prompt).toContain('</user-reactions>')
  })

  it('builds a bounded incremental review prompt with evidence and existing notes', async () => {
    const { botReviewPrompt } = await import('./bot')
    const prompt = botReviewPrompt({
      memoryPath: '/bots/main/memory',
      userPath: '/bots/shared/USER.md',
      reason: 'signals',
      mode: 'incremental',
      scopeHint: 'project:acme/web',
      evidenceSummary: ['[correction] User wanted preview instead of diff'],
      existingNotes: ['preview-check.md'],
    })
    expect(prompt).toContain('Review only the bounded evidence below')
    expect(prompt).toContain('Scope: project:acme/web')
    expect(prompt).toContain('<review-evidence>')
    expect(prompt).toContain('[correction] User wanted preview instead of diff')
    expect(prompt).toContain('<existing-notes>')
    expect(prompt).toContain('preview-check.md')
  })

  it('formats forwarded transcript chronologically with optional note', async () => {
    const { formatForwardedTranscript } = await import('./bot')
    const out = formatForwardedTranscript(
      [
        { id: '1', senderName: 'You', content: 'Check the build.' },
        { id: '2', senderName: 'SuperBot', content: 'All green.' },
      ],
      'FYI',
    )
    expect(out).toBe('FYI\n\n[Forwarded messages]\n\n**You**:\nCheck the build.\n\n**SuperBot**:\nAll green.')
    expect(formatForwardedTranscript([{ id: '1', senderName: 'You', content: 'Hi' }]))
      .toBe('[Forwarded messages]\n\n**You**:\nHi')
  })

  it('includes voice instructions in botSystemPrompt for voice role', async () => {
    const { botSystemPrompt: promptFn } = await import('./bot')
    const prompt = promptFn({
      spec: { name: 'Ops', description: 'Keeps CI green.' },
      isMain: false,
      role: 'voice',
      homePath: '/b/1',
      soulPath: '/b/1/SOUL.md',
      userPath: '/b/shared/USER.md',
      memoryPath: '/b/1/memory',
    })
    expect(prompt).toContain('live voice call')
  })

  it('builds a bounded Home Thread context preamble and skips system/botNotice rows', async () => {
    const { botVoiceContextPreamble } = await import('./bot')
    expect(botVoiceContextPreamble([])).toBeUndefined()
    const preamble = botVoiceContextPreamble([
      { id: 'n1', role: 'assistant', status: 'complete', providerId: 'system', createdAt: '', content: [{ type: 'text', text: 'Learned' }], metadata: { botNotice: { kind: 'learned', botId: 'b1', notes: [] } } },
      { id: 'u1', role: 'user', status: 'complete', providerId: 'claude', createdAt: '', content: [{ type: 'text', text: 'Check main branch' }] },
      { id: 'a1', role: 'assistant', status: 'complete', providerId: 'claude', createdAt: '', content: [{ type: 'text', text: 'Main is green.' }] },
    ])
    expect(preamble).toContain('<superone-bot-home-context>')
    expect(preamble).toContain('- User: Check main branch')
    expect(preamble).toContain('- Assistant: Main is green.')
    expect(preamble).not.toContain('Learned')
  })

  it('summarizes voice calls and formats durations', async () => {
    const { formatVoiceCallDuration, summarizeBotVoiceCall } = await import('./bot')
    expect(formatVoiceCallDuration(5_000)).toBe('00:05')
    expect(formatVoiceCallDuration(138_000)).toBe('02:18')
    expect(formatVoiceCallDuration(3_912_000)).toBe('1:05:12')

    const withMessages = summarizeBotVoiceCall({
      segments: [
        { role: 'user', text: 'How is CI?' },
        { role: 'user', text: 'Check release too.' },
        { role: 'assistant', text: 'Let me check.' },
      ],
      messages: [
        { id: 'u1', role: 'user', status: 'complete', providerId: 'claude', createdAt: '', content: [{ type: 'text', text: 'delegated' }] },
        { id: 'a1', role: 'assistant', status: 'complete', providerId: 'claude', createdAt: '', content: [{ type: 'text', text: '<spoken>CI is green.</spoken> Main and release both passed.' }] },
      ],
      durationMs: 65_000,
    })
    expect(withMessages.turns).toBe(1)
    expect(withMessages.cardSummary).toBe('Main and release both passed.')
    expect(withMessages.digestSummary).toContain('Duration 01:05')
    expect(withMessages.digestSummary).toContain('User: How is CI? Check release too.')
    expect(withMessages.digestSummary).toContain('Outcome: Main and release both passed.')

    const emptyCall = summarizeBotVoiceCall({ segments: [], messages: [], durationMs: 3_000 })
    expect(emptyCall.turns).toBe(0)
    expect(emptyCall.cardSummary).toBeUndefined()
    expect(emptyCall.digestSummary).toBe('Voice call ended with no transcript.')
  })
})
