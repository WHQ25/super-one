import { beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({ readGrokRateLimits: vi.fn() }))
const antigravityUsage = vi.hoisted(() => ({ readAntigravityRateLimits: vi.fn() }))
vi.mock('@superone/runtime/usage', () => runtime)
vi.mock('@superone/acp/antigravity-cli-usage', () => antigravityUsage)
vi.mock('../harness/antigravity-launch', () => ({ resolveDesktopAntigravityLaunch: vi.fn() }))
vi.mock('../shell-path', () => ({ ensureShellPath: vi.fn() }))
vi.mock('../agent/usage-log', () => ({ usageLog: { info: () => {}, warn: () => {} } }))

import { resolveDesktopAntigravityLaunch } from '../harness/antigravity-launch'
import { ensureShellPath } from '../shell-path'
import { getAcpRateLimits } from './acp-usage-service'

const SAMPLE = { title: 'Grok Build', planType: 'SuperGrok Heavy', windows: [{ label: 'Weekly limit', usedPercent: 12, resetsAt: null }], extraUsage: null }
const ANTIGRAVITY_SAMPLE = {
  title: 'Antigravity',
  planType: null,
  account: 'dev@example.com',
  windows: [{ id: 'gemini-5h', label: 'Gemini · 5 Hours', usedPercent: 10, resetsAt: null }],
  extraUsage: null,
}

describe('acp-usage-service', () => {
  beforeEach(() => {
    runtime.readGrokRateLimits.mockReset().mockResolvedValue({ value: SAMPLE })
    antigravityUsage.readAntigravityRateLimits.mockReset().mockResolvedValue(ANTIGRAVITY_SAMPLE)
  })

  it('reads Grok credits from the CLI login, passing a forced refresh through', async () => {
    await expect(getAcpRateLimits('grok-build', true)).resolves.toEqual(SAMPLE)
    expect(runtime.readGrokRateLimits).toHaveBeenCalledWith(expect.objectContaining({ force: true }))
  })

  it('reports nothing for agents without account credits', async () => {
    await expect(getAcpRateLimits('gemini')).resolves.toBeNull()
    expect(runtime.readGrokRateLimits).not.toHaveBeenCalled()
    expect(antigravityUsage.readAntigravityRateLimits).not.toHaveBeenCalled()
  })

  it('reads Antigravity quota and forwards force and apiProviderId', async () => {
    await expect(getAcpRateLimits('antigravity', true, 'antigravity-account:cli')).resolves.toEqual(ANTIGRAVITY_SAMPLE)
    expect(antigravityUsage.readAntigravityRateLimits).toHaveBeenCalledWith(true, 'antigravity-account:cli', {
      ensurePath: ensureShellPath,
      resolveLaunch: resolveDesktopAntigravityLaunch,
    })
  })
})
