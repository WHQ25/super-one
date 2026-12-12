import { describe, expect, it } from 'vitest'
import {
  decidePlatformRelease,
  formatPlatformDecision,
  parseBuildCodeSource,
  parseCliArgs,
} from './decide-mobile-release'
import {
  assertBuildCodeAdvances,
  highestShippedBuildCode,
  MOBILE_NON_FINGERPRINT_PATHSPECS,
  mobileEasChannel,
  mobileTagPrefix,
  parseMobileBuildTag,
} from './lib/mobile-tags'

describe('mobile-tags helpers', () => {
  it('maps platform and track to tag prefix and EAS channel', () => {
    expect(mobileTagPrefix('android', 'alpha')).toBe('android-alpha')
    expect(mobileTagPrefix('ios', 'alpha')).toBe('ios-alpha')
    expect(mobileTagPrefix('android', 'stable')).toBe('android')
    expect(mobileTagPrefix('ios', 'stable')).toBe('ios')

    expect(mobileEasChannel('android', 'alpha')).toBe('alpha')
    expect(mobileEasChannel('ios', 'alpha')).toBe('alpha')
    expect(mobileEasChannel('android', 'stable')).toBe('internal')
    expect(mobileEasChannel('ios', 'stable')).toBe('production')
  })

  it('parses mobile build tags and ignores other tracks', () => {
    expect(parseMobileBuildTag('mobile/android/v1.0.0-build50', 'android')).toEqual({
      version: '1.0.0',
      buildCode: 50,
    })
    expect(parseMobileBuildTag('mobile/android-alpha/v1.0.0-build51', 'android')).toBeNull()
    expect(parseMobileBuildTag('v0.90.0', 'android')).toBeNull()
  })

  it('computes highest shipped build code across published manifest and historical tags', () => {
    expect(
      highestShippedBuildCode(
        47,
        ['mobile/ios/v1.0.0-build50', 'mobile/ios/v1.0.0-build49', 'mobile/ios-alpha/v1.0.0-build52'],
        'ios',
      ),
    ).toBe(50)
  })

  it('excludes jest.config.js from non-fingerprint pathspecs', () => {
    expect(MOBILE_NON_FINGERPRINT_PATHSPECS).toContain(':!apps/mobile/jest.config.js')
    expect(MOBILE_NON_FINGERPRINT_PATHSPECS).toContain(':!apps/mobile/build-code.js')
  })

  it('rejects a build code that collides with a rolled-back historical tag', () => {
    expect(() =>
      assertBuildCodeAdvances({
        buildCode: 50,
        publishedBuildCode: 49,
        tags: ['mobile/ios/v1.0.0-build50'],
        platform: 'ios',
        track: 'stable',
      }),
    ).toThrow(/does not advance the highest shipped ios \(stable\) build 50/)

    expect(
      assertBuildCodeAdvances({
        buildCode: 51,
        publishedBuildCode: 49,
        tags: ['mobile/ios/v1.0.0-build50'],
        platform: 'ios',
        track: 'stable',
      }),
    ).toBe(50)
  })
})

describe('decidePlatformRelease', () => {
  it('returns nothing when no commits touch the mobile closure', () => {
    const decision = decidePlatformRelease({
      platform: 'android',
      track: 'stable',
      baseline: 'bffb0a588cde993571e47a5723eec6cbd88aea6d',
      commits: [],
      fingerprint: '',
      runtimeMatch: null,
      checkoutBuildCode: 50,
      highestTrackBuildCode: 50,
      highestGlobalBuildCode: 50,
    })
    expect(decision.action).toBe('nothing')
    expect(formatPlatformDecision(decision)).toBe('android: nothing (no mobile commits since bffb0a58)')
  })

  it('chooses OTA when runtime matches even when checkout build code equals shipped build code', () => {
    const decision = decidePlatformRelease({
      platform: 'android',
      track: 'stable',
      baseline: 'bffb0a588cde993571e47a5723eec6cbd88aea6d',
      commits: ['9c3aa8a8a feat(mobile): select and quote text'],
      fingerprint: '76413c04a1baeec9a0ce712f73fae9ecb46b3a42',
      runtimeMatch: { source: 'tag-fingerprint', buildCode: 50, tag: 'mobile/android/v1.0.0-build50' },
      checkoutBuildCode: 50,
      highestTrackBuildCode: 50,
      highestGlobalBuildCode: 50,
    })
    expect(decision.action).toBe('ota')
    expect(formatPlatformDecision(decision)).toContain('OTA (channel internal, runtime 76413c04 = build 50')
  })

  it('chooses native and flags build code collision when fingerprint moved without bumping', () => {
    const decision = decidePlatformRelease({
      platform: 'ios',
      track: 'stable',
      baseline: 'bffb0a588cde993571e47a5723eec6cbd88aea6d',
      commits: ['abcdef012 feat(mobile): add native module'],
      fingerprint: '1111222233334444',
      runtimeMatch: null,
      checkoutBuildCode: 50,
      highestTrackBuildCode: 50,
      highestGlobalBuildCode: 51,
    })
    expect(decision).toMatchObject({
      action: 'native',
      buildCodeReady: false,
      suggestedNextBuildCode: 52,
    })
    expect(formatPlatformDecision(decision)).toContain('needs bump → 52')
  })

  it('marks native build code ready when checkout already advanced past shipped track builds', () => {
    const decision = decidePlatformRelease({
      platform: 'ios',
      track: 'stable',
      baseline: 'bffb0a588cde993571e47a5723eec6cbd88aea6d',
      commits: ['abcdef012 feat(mobile): add native module'],
      fingerprint: '1111222233334444',
      runtimeMatch: null,
      checkoutBuildCode: 51,
      highestTrackBuildCode: 50,
      highestGlobalBuildCode: 51,
    })
    expect(decision).toMatchObject({
      action: 'native',
      buildCodeReady: true,
    })
    expect(formatPlatformDecision(decision)).toContain('checkout build 51 ready (> 50)')
  })
})

describe('parseBuildCodeSource & parseCliArgs', () => {
  it('parses BUILD_CODE from build-code.js source', () => {
    expect(parseBuildCodeSource('const BUILD_CODE = 50\nmodule.exports = { BUILD_CODE }')).toBe(50)
    expect(() => parseBuildCodeSource('const BUILD_CODE = 0')).toThrow(/BUILD_CODE/)
  })

  it('parses CLI arguments with defaults', () => {
    expect(parseCliArgs([])).toEqual({
      track: 'alpha',
      ref: 'HEAD',
      platforms: ['android', 'ios'],
      json: false,
    })
    expect(parseCliArgs(['--track', 'stable', '--ref', 'v0.90.0-alpha.3', '--platform', 'ios', '--json'])).toEqual({
      track: 'stable',
      ref: 'v0.90.0-alpha.3',
      platforms: ['ios'],
      json: true,
    })
    expect(() => parseCliArgs(['--track', 'beta'])).toThrow(/--track must be/)
  })
})
