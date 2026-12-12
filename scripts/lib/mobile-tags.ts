import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MobileUpdatePlatform, MobileUpdateTrack } from '../../packages/shared/src/mobile-updates.ts'

export const MOBILE_CLOSURE_PATHSPECS = [
  ':/apps/mobile',
  ':/packages/chat-view',
  ':/packages/chat-core',
  ':/packages/relay-client',
  ':/packages/shared',
] as const

export const MOBILE_NON_FINGERPRINT_PATHSPECS = [
  ':!apps/mobile/src',
  ':!apps/mobile/scripts',
  ':!apps/mobile/build-code.js',
  ':!apps/mobile/jest.config.js',
  ':!apps/mobile/jest.setup.ts',
  ':!apps/mobile/*.md',
  ':!apps/mobile/**/*.md',
  ':!apps/mobile/**/*.test.ts',
  ':!apps/mobile/**/*.test.tsx',
] as const

export function mobileTagPrefix(platform: MobileUpdatePlatform, track: MobileUpdateTrack): string {
  return track === 'alpha' ? `${platform}-alpha` : platform
}

export function mobileEasChannel(platform: MobileUpdatePlatform, track: MobileUpdateTrack): string {
  if (track === 'alpha') return 'alpha'
  return platform === 'android' ? 'internal' : 'production'
}

export function parseMobileBuildTag(
  tag: string,
  prefix: string,
): { version: string; buildCode: number } | null {
  const head = `mobile/${prefix}/v`
  if (!tag.startsWith(head)) return null
  const rest = tag.slice(head.length)
  const match = /^(.+)-build(\d+)$/.exec(rest)
  if (!match) return null
  const buildCode = Number(match[2])
  if (!Number.isSafeInteger(buildCode) || buildCode <= 0) return null
  return { version: match[1]!, buildCode }
}

export function highestShippedBuildCode(
  publishedBuildCode: number | null,
  tags: readonly string[],
  prefix: string,
): number {
  let highest = publishedBuildCode ?? 0
  for (const tag of tags) {
    const parsed = parseMobileBuildTag(tag, prefix)
    if (parsed && parsed.buildCode > highest) highest = parsed.buildCode
  }
  return highest
}

export function assertBuildCodeAdvances(input: {
  buildCode: number
  publishedBuildCode: number | null
  tags: readonly string[]
  platform: MobileUpdatePlatform
  track: MobileUpdateTrack
}): number {
  const prefix = mobileTagPrefix(input.platform, input.track)
  const highest = highestShippedBuildCode(input.publishedBuildCode, input.tags, prefix)
  if (input.buildCode <= highest) {
    throw new Error(
      `build code ${input.buildCode} does not advance the highest shipped ${input.platform} (${input.track}) build ${highest}; ` +
        'bump apps/mobile/build-code.js before queueing a native build',
    )
  }
  return highest
}

export function parseBuildCodeSource(source: string): number {
  const match = /\bconst\s+BUILD_CODE\s*=\s*(\d+)\b/.exec(source)
  const value = match ? Number(match[1]) : Number.NaN
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error('could not parse BUILD_CODE from apps/mobile/build-code.js')
  }
  return value
}

export function readCheckoutBuildCode(repoRoot: string): number {
  return parseBuildCodeSource(readFileSync(join(repoRoot, 'apps/mobile/build-code.js'), 'utf8'))
}

export function listRemoteMobileTags(repoRoot: string, prefix: string): string[] {
  const raw = execFileSync('git', ['ls-remote', '--tags', 'origin', `refs/tags/mobile/${prefix}/v*`], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
  return raw
    .split('\n')
    .map((line) => line.split(/\s+/)[1]?.replace(/^refs\/tags\//, '').replace(/\^\{\}$/, '') ?? '')
    .filter(Boolean)
}
