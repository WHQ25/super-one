import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  antigravityPermissionLaunchProfile,
  applyAntigravityPermissionLaunchArgs,
  prepareAntigravityLaunch,
} from './antigravity-launch'
import { prepareAntigravitySpawnContext } from './antigravity-profile'
import { authenticateAntigravityRuntime } from './antigravity-runtime-bridge'

describe('antigravity permission launch profile', () => {
  it('maps permission modes to launch profiles and CLI flags without duplicating args', () => {
    expect(antigravityPermissionLaunchProfile(undefined)).toBe('standard')
    expect(antigravityPermissionLaunchProfile('default')).toBe('standard')
    expect(antigravityPermissionLaunchProfile('acceptEdits')).toBe('standard')
    expect(antigravityPermissionLaunchProfile('plan')).toBe('standard')
    expect(antigravityPermissionLaunchProfile('auto')).toBe('auto')
    expect(antigravityPermissionLaunchProfile('bypassPermissions')).toBe('bypass')

    expect(applyAntigravityPermissionLaunchArgs(['acp'], 'default')).toEqual(['acp'])
    expect(applyAntigravityPermissionLaunchArgs(['acp'], 'acceptEdits')).toEqual(['acp'])
    expect(applyAntigravityPermissionLaunchArgs(['acp'], 'plan')).toEqual(['acp'])
    expect(applyAntigravityPermissionLaunchArgs(['acp'], 'auto')).toEqual([
      'acp',
      '--sandbox',
      '--dangerously-skip-permissions',
    ])
    expect(applyAntigravityPermissionLaunchArgs(['acp'], 'bypassPermissions')).toEqual([
      'acp',
      '--dangerously-skip-permissions',
    ])
    expect(
      applyAntigravityPermissionLaunchArgs(
        ['acp', '--sandbox', '--dangerously-skip-permissions'],
        'auto',
      ),
    ).toEqual(['acp', '--sandbox', '--dangerously-skip-permissions'])
    expect(applyAntigravityPermissionLaunchArgs(['acp', '--', 'extra'], 'auto')).toEqual([
      'acp',
      '--sandbox',
      '--dangerously-skip-permissions',
      '--',
      'extra',
    ])
  })
})

describe('antigravity custom Gemini API provider launch', () => {
  it('injects GEMINI_API_KEY, GOOGLE_GEMINI_BASE_URL, and --settings without managed profile dir', () => {
    const customHome = mkdtempSync(join(tmpdir(), 'agy-custom-gemini-'))
    try {
      const ctx = prepareAntigravitySpawnContext({
        customHome,
        geminiApiProvider: {
          credentialId: 'cred-1',
          apiKey: 'gem-key-123',
          baseUrl: 'https://relay.example.com/v1beta',
          models: [
            { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
            { id: 'gemini-2.5-flash' },
          ],
          extraEnv: { CUSTOM_FLAG: 'yes' },
        },
      })
      try {
        expect(ctx.geminiDir).toBeNull()
        expect(ctx.extraEnv.GEMINI_API_KEY).toBe('gem-key-123')
        expect(ctx.extraEnv.GOOGLE_GEMINI_BASE_URL).toBe('https://relay.example.com')
        expect(ctx.extraEnv.CUSTOM_FLAG).toBe('yes')
        expect(ctx.extraEnv.GEMINI_HOME).toBeUndefined()

        const settingsIdx = ctx.rootArgs.indexOf('--settings')
        expect(settingsIdx).toBeGreaterThanOrEqual(0)
        const parsed = JSON.parse(ctx.rootArgs[settingsIdx + 1]!)
        expect(parsed).toEqual({
          modelProvider: 'gemini',
          customModelsConfig: {
            customModels: {
              'Gemini 2.5 Pro': { modelName: 'gemini-2.5-pro' },
              'gemini-2.5-flash': { modelName: 'gemini-2.5-flash' },
            },
          },
        })
      } finally {
        ctx.cleanup()
      }

      const launched = prepareAntigravityLaunch({
        args: ['acp'],
        permissionMode: 'auto',
        geminiApiProvider: {
          apiKey: 'gem-key-456',
          baseUrl: 'https://api.example.com/gemini/v1beta/',
        },
      })
      try {
        const idx = launched.args.indexOf('--settings')
        const acpIdx = launched.args.indexOf('acp')
        expect(idx).toBeGreaterThanOrEqual(0)
        expect(idx).toBeLessThan(acpIdx)
        expect(launched.args).toContain('--sandbox')
        expect(launched.env.GEMINI_API_KEY).toBe('gem-key-456')
        expect(launched.env.GOOGLE_GEMINI_BASE_URL).toBe('https://api.example.com/gemini')
        expect(JSON.parse(launched.args[idx + 1]!)).toEqual({ modelProvider: 'gemini' })
      } finally {
        launched.spawnOptions.onExit?.()
      }
    } finally {
      rmSync(customHome, { recursive: true, force: true })
    }
  })

  it('authenticates with gemini-api-key when authMethodOverride is gemini-api-key', async () => {
    const request = vi.fn().mockResolvedValue({})
    await authenticateAntigravityRuntime(
      { agent: { request } } as never,
      null,
      undefined,
      'gemini-api-key',
    )
    expect(request).toHaveBeenCalledWith('authenticate', { methodId: 'gemini-api-key' })
  })
})
