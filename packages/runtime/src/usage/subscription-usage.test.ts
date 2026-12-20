import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const reading = (planType: string) => ({ value: { planType, windows: [{ label: '5h', usedPercent: 10, resetsAt: null }], extraUsage: null } })
  return {
    reading,
    claude: vi.fn(async (_dir: string | null) => reading('Max')),
    codex: vi.fn(async (_opts: { home?: string }) => reading('Pro')),
    antigravity: vi.fn(),
    grok: vi.fn(async () => ({ value: null as { planType: string; account?: string; windows: { label: string; usedPercent: number; resetsAt: null }[]; extraUsage: null } | null })),
  }
})

vi.mock('./claude', () => ({ readClaudeRateLimits: mocks.claude }))
vi.mock('./codex', () => ({ readCodexRateLimits: mocks.codex }))
vi.mock('./grok', () => ({ readGrokRateLimits: mocks.grok }))
vi.mock('./opencode', () => ({ readOpenCodeGoRateLimits: async () => ({ value: null }) }))
vi.mock('./cursor', () => ({ readCursorRateLimits: async () => ({ value: null }) }))
vi.mock('./antigravity', () => ({ ANTIGRAVITY_CLI_LOGIN_CACHE_KEY: 'cli-login', readAntigravityCliUsage: mocks.antigravity }))

const { readSubscriptionUsage } = await import('./index')

describe('readSubscriptionUsage', () => {
  beforeEach(() => {
    mocks.claude.mockClear()
    mocks.codex.mockClear()
    mocks.grok.mockReset().mockResolvedValue({ value: null })
  })

  it('reads every managed account and names the launch id that runs on it', async () => {
    const rows = await readSubscriptionUsage({
      claudeAccounts: [{ credentialDir: '/claude/b', label: 'b@example.com', apiProviderId: 'claude-account:/claude/b' }],
      codexAccounts: [
        { home: '/codex/a', label: 'a@example.com', apiProviderId: 'codex-account:a', isDefault: true },
        { home: '/codex/b', label: 'b@example.com', apiProviderId: 'codex-account:b' },
      ],
    })

    expect(mocks.codex.mock.calls.map(([opts]) => opts.home)).toEqual(['/codex/a', '/codex/b'])
    expect(rows.map(({ harness, account, apiProviderId, isDefault }) => ({ harness, account, apiProviderId, isDefault }))).toEqual([
      { harness: 'claude', account: 'b@example.com', apiProviderId: 'claude-account:/claude/b', isDefault: undefined },
      { harness: 'codex', account: 'a@example.com', apiProviderId: 'codex-account:a', isDefault: true },
      { harness: 'codex', account: 'b@example.com', apiProviderId: 'codex-account:b', isDefault: undefined },
    ])
  })

  it('reads only the default logins on a host without managed accounts', async () => {
    const rows = await readSubscriptionUsage({ codexAccounts: [] })

    expect(mocks.claude).toHaveBeenCalledWith(null, expect.anything())
    expect(mocks.codex).toHaveBeenCalledWith(expect.objectContaining({ home: undefined }))
    expect(rows.map(({ harness, account, apiProviderId }) => ({ harness, account, apiProviderId }))).toEqual([
      { harness: 'claude', account: null, apiProviderId: null },
      { harness: 'codex', account: null, apiProviderId: null },
    ])
  })

  it('skips unrequested sources and preserves the upstream timestamp', async () => {
    const sample = { ...mocks.reading('Max').value, fetchedAt: 42 }
    mocks.claude.mockResolvedValueOnce({ value: sample })
    const rows = await readSubscriptionUsage({ harnesses: new Set(['claude']) })
    expect(rows).toMatchObject([{ harness: 'claude', fetchedAt: 42 }])
    expect(mocks.codex).not.toHaveBeenCalled()
    expect(mocks.grok).not.toHaveBeenCalled()
  })

  it('names the Grok login from the email on its usage reading', async () => {
    mocks.grok.mockResolvedValue({
      value: { planType: 'SuperGrok', account: 'dev@x.ai', windows: [{ label: 'Weekly limit', usedPercent: 1, resetsAt: null }], extraUsage: null },
    })

    const rows = await readSubscriptionUsage({ codexAccounts: [] })

    expect(rows.find((row) => row.harness === 'grok')).toMatchObject({
      account: 'dev@x.ai',
      apiProviderId: null,
      planType: 'SuperGrok',
    })
  })

  it('lists the Antigravity CLI login only when the host says how to run it', async () => {
    mocks.antigravity.mockResolvedValue({ title: 'Antigravity', planType: null, windows: [{ label: 'Gemini · 5 Hours', usedPercent: 30, resetsAt: null }], extraUsage: null })
    expect((await readSubscriptionUsage({ codexAccounts: [] })).some((row) => row.harness === 'antigravity')).toBe(false)
    expect(mocks.antigravity).not.toHaveBeenCalled()

    const launch = async () => ({ command: '/bin/agy', cwd: '/home/n', env: {} })
    const rows = await readSubscriptionUsage({ codexAccounts: [], antigravity: launch, force: true })
    expect(mocks.antigravity).toHaveBeenCalledWith({ cacheKey: 'cli-login', force: true, launch })
    expect(rows.find((row) => row.harness === 'antigravity')).toMatchObject({ account: null, windows: [{ label: 'Gemini · 5 Hours', usedPercent: 30 }] })
  })
})
