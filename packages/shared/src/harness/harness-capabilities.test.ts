import { describe, it, expect } from 'vitest'
import { HARNESS_CAPABILITIES, resolveGoalCapability } from './harness-capabilities'

describe('HARNESS_CAPABILITIES', () => {
  it('marks ACP hosts as supporting MCP, plan approval, and todos', () => {
    for (const id of ['acp-grok', 'acp-antigravity'] as const) {
      const acp = HARNESS_CAPABILITIES[id]
      expect(acp.supportsMcp).toBe(true)
      expect(acp.supportsPlanMode).toBe(true)
      expect(acp.supportsTodos).toBe(true)
      expect(acp.supportsSubagents).toBe(false)
      expect(acp.supportsTaskStop).toBe(false)
      expect(acp.supportsCompact).toBe(true)
      expect(acp.supportsQueuedSteer).toBe(true)
      expect(acp.supportsFork).toBe(true)
      expect(acp.supportsNativeFork).toBe(id === 'acp-grok')
    }
    expect(HARNESS_CAPABILITIES.cursor.supportsFork).toBe(true)
    expect(HARNESS_CAPABILITIES.cursor.supportsNativeFork).toBe(false)
  })

  it('keeps Claude full-stack capabilities', () => {
    const c = HARNESS_CAPABILITIES.claude
    expect(c.supportsMcp).toBe(true)
    expect(c.supportsPlanMode).toBe(true)
    expect(c.supportsTodos).toBe(true)
    expect(c.supportsSubagents).toBe(true)
    expect(c.supportsTaskStop).toBe(true)
    expect(c.supportsQueuedSteer).toBe(true)
  })

  it('advertises the Codex experiences wired through app-server', () => {
    const codex = HARNESS_CAPABILITIES.codex
    expect(codex.supportsMcp).toBe(true)
    expect(codex.supportsPlanMode).toBe(true)
    expect(codex.supportsTodos).toBe(false)
    expect(codex.supportsSubagents).toBe(false)
    expect(codex.supportsTaskStop).toBe(false)
    expect(codex.supportsCompact).toBe(true)
    expect(codex.supportsQueuedSteer).toBe(true)
  })
})

describe('per-task stop', () => {
  it('keeps the status-bar stop for harnesses whose backend implements stopTask', () => {
    expect(HARNESS_CAPABILITIES.claude.supportsTaskStop).toBe(true)
    expect(HARNESS_CAPABILITIES.dsh.supportsTaskStop).toBe(true)
    for (const id of ['codex', 'acp-grok', 'acp-antigravity', 'opencode', 'cursor'] as const) {
      expect(HARNESS_CAPABILITIES[id].supportsTaskStop).toBe(false)
    }
  })
})

describe('per-task background', () => {
  it('enables backgrounding foreground tasks only for Claude', () => {
    expect(HARNESS_CAPABILITIES.claude.supportsTaskBackground).toBe(true)
    for (const id of ['codex', 'acp-grok', 'acp-antigravity', 'opencode', 'cursor', 'dsh'] as const) {
      expect(HARNESS_CAPABILITIES[id].supportsTaskBackground).toBe(false)
    }
  })
})

describe('resolveGoalCapability', () => {
  it('carries a bot\'s servers into any cwd wherever the host builds the list, and reloads them live only where the runtime can', () => {
    const ids = Object.keys(HARNESS_CAPABILITIES) as Array<keyof typeof HARNESS_CAPABILITIES>
    expect(ids.filter((id) => HARNESS_CAPABILITIES[id].botToolServers !== 'any-cwd')).toEqual(['dsh'])
    expect(ids.filter((id) => HARNESS_CAPABILITIES[id].mcpServersHotReload).sort()).toEqual(['acp-grok', 'claude', 'cursor', 'opencode'])
    for (const id of ids) {
      expect(HARNESS_CAPABILITIES[id].botToolReload.miniapp).toBe('instant')
    }
    expect(HARNESS_CAPABILITIES.claude.botToolReload).toEqual({ mcp: 'live', skill: 'live', miniapp: 'instant' })
    expect(HARNESS_CAPABILITIES.codex.botToolReload).toEqual({ mcp: 'rebuild', skill: 'live', miniapp: 'instant' })
    expect(HARNESS_CAPABILITIES.opencode.botToolReload).toEqual({ mcp: 'live', skill: 'next-turn', miniapp: 'instant' })
    expect(HARNESS_CAPABILITIES.dsh.botToolReload).toEqual({ mcp: 'unsupported', skill: 'live', miniapp: 'instant' })
  })

  it('returns the harness entry for non-ACP harnesses', () => {
    expect(resolveGoalCapability('claude')?.canPause).toBe(false)
    expect(resolveGoalCapability('codex')?.transport).toBe('rpc')
    expect(resolveGoalCapability('opencode')).toBeNull()
  })

  it('grants goal capabilities to both Grok and Antigravity', () => {
    expect(resolveGoalCapability('acp-grok')?.canPause).toBe(true)
    expect(resolveGoalCapability('acp', 'grok-build')?.canPause).toBe(true)
    expect(resolveGoalCapability('acp', null)?.canPause).toBe(true)
    expect(resolveGoalCapability('acp-antigravity')).toEqual({
      lifecycleArgs: [],
      canPause: false,
      transport: 'slash',
      semantics: 'objective',
    })
    expect(resolveGoalCapability('acp', 'antigravity')).toEqual({
      lifecycleArgs: [],
      canPause: false,
      transport: 'slash',
      semantics: 'objective',
    })
  })

  it('has no goal surface without a harness', () => {
    expect(resolveGoalCapability(null)).toBeNull()
  })
})

describe('goal lifecycle args', () => {
  it('lets Claude pass only /goal clear through, since it has no pause', () => {
    expect(HARNESS_CAPABILITIES.claude.goal?.lifecycleArgs).toEqual(['clear'])
  })

  it('routes every Codex /goal line to the dialog, because transitions are RPCs', () => {
    expect(HARNESS_CAPABILITIES.codex.goal?.lifecycleArgs).toEqual([])
  })
})
