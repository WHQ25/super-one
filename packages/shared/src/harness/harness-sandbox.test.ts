import { describe, expect, it } from 'vitest'
import type { HarnessId, SandboxMode } from '../agent-types'
import {
  coerceSandboxModeForHarness,
  harnessSandboxModes,
  harnessSandboxSupportLevel,
  harnessSupportsSandbox,
  resolveSandboxMode,
  sandboxModeFromInfo,
} from './harness-sandbox'

const OFF = { enabled: false, autoAllowBash: false }
const ON = { enabled: true, autoAllowBash: false }
const AUTO = { enabled: true, autoAllowBash: true }

describe('a harness that drives its own sandbox', () => {
  it('reports the mode the session is actually set to', () => {
    expect(resolveSandboxMode({ harnessId: 'claude', sandboxInfo: OFF })).toBe('off')
    expect(resolveSandboxMode({ harnessId: 'claude', sandboxInfo: ON })).toBe('on')
    expect(resolveSandboxMode({ harnessId: 'claude', sandboxInfo: AUTO })).toBe('auto')
  })

  // Cursor's SDK has no autoAllowBash, so `auto` has to land somewhere it can honour.
  it('folds Cursor onto plain on, because it has no auto', () => {
    expect(harnessSandboxModes('cursor')).toEqual(['off', 'on'])
    expect(resolveSandboxMode({ harnessId: 'cursor', sandboxInfo: AUTO })).toBe('on')
    expect(coerceSandboxModeForHarness('cursor', 'auto')).toBe('on')
  })

  it('reads a session with no reported sandbox as off', () => {
    expect(sandboxModeFromInfo(null)).toBe('off')
    expect(resolveSandboxMode({ harnessId: 'claude', sandboxInfo: null })).toBe('off')
  })
})

describe('a harness that folds sandbox into its permission setting', () => {
  it.each([
    ['plan', 'on'],
    ['default', 'on'],
    ['auto', 'on'],
    ['acceptEdits', 'on'],
    ['dontAsk', 'on'],
    ['bypassPermissions', 'off'],
  ] as Array<[string, SandboxMode]>)('reads %s as sandbox %s for codex and dsh', (permissionMode, expected) => {
    for (const harnessId of ['codex', 'dsh'] as HarnessId[]) {
      expect(resolveSandboxMode({ harnessId, permissionMode })).toBe(expected)
    }
  })

  // The desktop store holds Codex's own preset, which is finer than the carrier mode.
  it('prefers Codex’s native preset when the caller has one', () => {
    expect(resolveSandboxMode({ harnessId: 'codex', permissionMode: 'default', codexPreset: 'full-access' })).toBe('off')
    expect(resolveSandboxMode({ harnessId: 'codex', permissionMode: 'bypassPermissions', codexPreset: 'read-only' })).toBe('on')
  })

  it('ignores a sandboxInfo it was handed — the permission setting is the answer', () => {
    expect(resolveSandboxMode({ harnessId: 'codex', permissionMode: 'bypassPermissions', sandboxInfo: AUTO })).toBe('off')
  })
})

describe('a harness SuperOne does not drive', () => {
  // Grok confines itself at process start; claiming `off` would deny a real sandbox.
  it('reports the sandbox ACP observed about itself', () => {
    expect(resolveSandboxMode({ harnessId: 'acp-grok', sandboxInfo: ON })).toBe('on')
    expect(resolveSandboxMode({ harnessId: 'acp-grok', sandboxInfo: null })).toBe('off')
    expect(resolveSandboxMode({ harnessId: 'acp-antigravity', sandboxInfo: ON })).toBe('on')
  })

  it('reports off for OpenCode, which has no sandbox mechanism at all', () => {
    expect(resolveSandboxMode({ harnessId: 'opencode', sandboxInfo: AUTO, permissionMode: 'plan' })).toBe('off')
  })
})

describe('sandbox control per harness', () => {
  it('supports sandbox for Claude and Cursor only', () => {
    expect(harnessSupportsSandbox('claude')).toBe(true)
    expect(harnessSupportsSandbox('cursor')).toBe(true)
    expect(harnessSupportsSandbox('codex')).toBe(false)
    expect(harnessSupportsSandbox('acp-grok')).toBe(false)
    expect(harnessSupportsSandbox('opencode')).toBe(false)
  })

  it('offers off/on for Cursor and full set for Claude', () => {
    expect(harnessSandboxModes('cursor')).toEqual(['off', 'on'])
    expect(harnessSandboxModes('claude')).toEqual(['off', 'on', 'auto'])
  })

  it('coerces Cursor auto sandbox to on', () => {
    expect(coerceSandboxModeForHarness('cursor', 'auto')).toBe('on')
    expect(coerceSandboxModeForHarness('cursor', 'on')).toBe('on')
    expect(coerceSandboxModeForHarness('cursor', 'off')).toBe('off')
    expect(coerceSandboxModeForHarness('claude', 'auto')).toBe('auto')
  })

  it('ignores Claude Linux conditional probe for Cursor', () => {
    expect(harnessSandboxSupportLevel('cursor', 'conditional')).toBe('always')
    expect(harnessSandboxSupportLevel('cursor', 'unsupported')).toBe('unsupported')
    expect(harnessSandboxSupportLevel('cursor', 'always')).toBe('always')
    expect(harnessSandboxSupportLevel('claude', 'conditional')).toBe('conditional')
  })
})
