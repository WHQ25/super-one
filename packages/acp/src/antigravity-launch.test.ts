import { describe, expect, it } from 'vitest'
import {
  antigravityPermissionLaunchProfile,
  applyAntigravityPermissionLaunchArgs,
} from './antigravity-launch'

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
