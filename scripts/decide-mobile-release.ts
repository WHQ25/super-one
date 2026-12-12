#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  fetchMobileUpdateManifest,
  type MobileUpdatePlatform,
  type MobileUpdateTrack,
} from '../packages/shared/src/mobile-updates.ts'
import {
  highestShippedBuildCode,
  MOBILE_CLOSURE_PATHSPECS,
  MOBILE_NON_FINGERPRINT_PATHSPECS,
  mobileEasChannel,
  mobileTagPrefix,
  parseBuildCodeSource,
  parseMobileBuildTag,
} from './lib/mobile-tags.ts'
export { parseBuildCodeSource }

const EAS_CLI_VERSION = '24.0.0'

export type RuntimeMatch = {
  source: 'eas-build' | 'manifest' | 'tag-diff' | 'tag-fingerprint'
  buildCode: number
  tag?: string
}

export type PlatformDecision =
  | {
      platform: MobileUpdatePlatform
      track: MobileUpdateTrack
      channel: string
      action: 'nothing'
      baseline: string | null
      commitCount: 0
      commits: []
    }
  | {
      platform: MobileUpdatePlatform
      track: MobileUpdateTrack
      channel: string
      action: 'ota'
      baseline: string | null
      commitCount: number
      commits: string[]
      fingerprint: string
      runtimeMatch: RuntimeMatch
    }
  | {
      platform: MobileUpdatePlatform
      track: MobileUpdateTrack
      channel: string
      action: 'native'
      baseline: string | null
      commitCount: number
      commits: string[]
      fingerprint: string
      checkoutBuildCode: number
      highestTrackBuildCode: number
      highestGlobalBuildCode: number
      buildCodeReady: boolean
      suggestedNextBuildCode: number
    }

export function decidePlatformRelease(input: {
  platform: MobileUpdatePlatform
  track: MobileUpdateTrack
  baseline: string | null
  commits: string[]
  fingerprint: string
  runtimeMatch: RuntimeMatch | null
  checkoutBuildCode: number
  highestTrackBuildCode: number
  highestGlobalBuildCode: number
}): PlatformDecision {
  const channel = mobileEasChannel(input.platform, input.track)
  if (input.commits.length === 0) {
    return {
      platform: input.platform,
      track: input.track,
      channel,
      action: 'nothing',
      baseline: input.baseline,
      commitCount: 0,
      commits: [],
    }
  }
  if (input.runtimeMatch) {
    return {
      platform: input.platform,
      track: input.track,
      channel,
      action: 'ota',
      baseline: input.baseline,
      commitCount: input.commits.length,
      commits: input.commits,
      fingerprint: input.fingerprint,
      runtimeMatch: input.runtimeMatch,
    }
  }
  const buildCodeReady = input.checkoutBuildCode > input.highestTrackBuildCode
  const suggestedNextBuildCode = Math.max(input.checkoutBuildCode, input.highestGlobalBuildCode) + 1
  return {
    platform: input.platform,
    track: input.track,
    channel,
    action: 'native',
    baseline: input.baseline,
    commitCount: input.commits.length,
    commits: input.commits,
    fingerprint: input.fingerprint,
    checkoutBuildCode: input.checkoutBuildCode,
    highestTrackBuildCode: input.highestTrackBuildCode,
    highestGlobalBuildCode: input.highestGlobalBuildCode,
    buildCodeReady,
    suggestedNextBuildCode,
  }
}

export function formatPlatformDecision(decision: PlatformDecision): string {
  const shortBase = decision.baseline ? decision.baseline.slice(0, 8) : 'initial'
  if (decision.action === 'nothing') {
    return `${decision.platform}: nothing (no mobile commits since ${shortBase})`
  }
  if (decision.action === 'ota') {
    return (
      `${decision.platform}: OTA (channel ${decision.channel}, runtime ${decision.fingerprint.slice(0, 8)} = ` +
      `build ${decision.runtimeMatch.buildCode} via ${decision.runtimeMatch.source}, ` +
      `${decision.commitCount} commits since ${shortBase})`
    )
  }
  const codeStatus = decision.buildCodeReady
    ? `checkout build ${decision.checkoutBuildCode} ready (> ${decision.highestTrackBuildCode})`
    : `checkout build ${decision.checkoutBuildCode} <= shipped ${decision.highestTrackBuildCode}, needs bump → ${decision.suggestedNextBuildCode}`
  return (
    `${decision.platform}: native (channel ${decision.channel}, fingerprint ${decision.fingerprint.slice(0, 8)} ` +
    `not shipped, ${codeStatus}, ${decision.commitCount} commits since ${shortBase})`
  )
}

export function parseCliArgs(argv: string[]): {
  track: MobileUpdateTrack
  ref: string
  platforms: MobileUpdatePlatform[]
  json: boolean
} {
  let track: MobileUpdateTrack = 'alpha'
  let ref = 'HEAD'
  let platforms: MobileUpdatePlatform[] = ['android', 'ios']
  let json = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--track') {
      const v = argv[++i]
      if (v !== 'alpha' && v !== 'stable') throw new Error(`--track must be alpha|stable (got ${v})`)
      track = v
    } else if (a === '--ref') {
      ref = (argv[++i] ?? '').trim() || 'HEAD'
    } else if (a === '--platform') {
      const v = argv[++i]
      if (v === 'both') platforms = ['android', 'ios']
      else if (v === 'android' || v === 'ios') platforms = [v]
      else throw new Error(`--platform must be android|ios|both (got ${v})`)
    } else if (a === '--json') {
      json = true
    } else {
      throw new Error(`unknown arg: ${a}`)
    }
  }
  return { track, ref, platforms, json }
}

function git(repoRoot: string, args: string[]): string {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim()
}

function gitOk(repoRoot: string, args: string[]): boolean {
  try {
    execFileSync('git', args, { cwd: repoRoot, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function runEasJson(mobileDir: string, args: string[], env: NodeJS.ProcessEnv): unknown {
  const out = execFileSync('bunx', [`eas-cli@${EAS_CLI_VERSION}`, ...args], {
    cwd: mobileDir,
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  return JSON.parse(out)
}

function computeFingerprintInDir(
  mobileDir: string,
  platform: MobileUpdatePlatform,
  track: MobileUpdateTrack,
): string {
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (track === 'alpha') env.APP_VARIANT = 'alpha'
  else delete env.APP_VARIANT
  const out = execFileSync(
    'bunx',
    ['@expo/fingerprint', 'fingerprint:generate', '--platform', platform],
    { cwd: mobileDir, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const hash = (JSON.parse(out) as { hash?: unknown }).hash
  if (typeof hash !== 'string' || !hash) throw new Error(`failed to compute ${platform} fingerprint`)
  return hash
}

function withWorktree<T>(repoRoot: string, ref: string, fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'superone-mobile-decide-'))
  try {
    execFileSync('git', ['worktree', 'add', '--detach', '--quiet', dir, ref], { cwd: repoRoot })
    execFileSync('bun', ['install', '--frozen-lockfile', '--ignore-scripts', '--silent'], { cwd: dir })
    return fn(dir)
  } finally {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: repoRoot, stdio: 'ignore' })
    } catch {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

function resolveBaseline(
  repoRoot: string,
  channel: string,
  latestTag: string | null,
  env: NodeJS.ProcessEnv,
): string | null {
  const mobileDir = join(repoRoot, 'apps/mobile')
  let otaCommit: string | null = null
  try {
    const list = runEasJson(
      mobileDir,
      ['update:list', '--branch', channel, '--limit', '1', '--json', '--non-interactive'],
      env,
    ) as { currentPage?: Array<{ group?: string }> }
    const group = list.currentPage?.[0]?.group
    if (group) {
      const viewed = runEasJson(mobileDir, ['update:view', group, '--json'], env) as Array<{
        gitCommitHash?: string
      }>
      const commit = viewed[0]?.gitCommitHash
      if (commit && gitOk(repoRoot, ['cat-file', '-e', `${commit}^{commit}`])) otaCommit = commit
    }
  } catch {
    otaCommit = null
  }
  const tagCommit = latestTag ? git(repoRoot, ['rev-parse', `${latestTag}^{commit}`]) : null
  if (!otaCommit) return tagCommit
  if (!tagCommit) return otaCommit
  if (gitOk(repoRoot, ['merge-base', '--is-ancestor', otaCommit, tagCommit])) return tagCommit
  return otaCommit
}

async function resolveRuntimeMatch(input: {
  repoRoot: string
  platform: MobileUpdatePlatform
  track: MobileUpdateTrack
  channel: string
  targetSha: string
  fingerprint: string
  latestTag: string | null
  prefix: string
  env: NodeJS.ProcessEnv
}): Promise<RuntimeMatch | null> {
  const mobileDir = join(input.repoRoot, 'apps/mobile')
  let easMatch: RuntimeMatch | null = null
  try {
    const raw = runEasJson(
      mobileDir,
      [
        'build:list',
        '--platform',
        input.platform,
        '--channel',
        input.channel,
        '--status',
        'finished',
        '--fingerprint-hash',
        input.fingerprint,
        '--limit',
        '1',
        '--json',
        '--non-interactive',
      ],
      input.env,
    ) as Array<{ appBuildVersion?: string }>
    const buildCode = Number(raw[0]?.appBuildVersion)
    if (Number.isSafeInteger(buildCode) && buildCode > 0) {
      easMatch = { source: 'eas-build', buildCode }
    }
  } catch {
    easMatch = null
  }
  if (easMatch) return easMatch

  const manifest = await fetchMobileUpdateManifest({ platform: input.platform, track: input.track })
  if (manifest?.runtimeVersion && manifest.runtimeVersion === input.fingerprint) {
    return { source: 'manifest', buildCode: manifest.buildCode }
  }

  if (!input.latestTag) return null
  const parsedTag = parseMobileBuildTag(input.latestTag, input.prefix)
  if (!parsedTag) return null

  const unchanged = gitOk(input.repoRoot, [
    'diff',
    '--quiet',
    `${input.latestTag}..${input.targetSha}`,
    '--',
    'apps/mobile',
    ...MOBILE_NON_FINGERPRINT_PATHSPECS,
  ])
  if (unchanged) {
    return { source: 'tag-diff', buildCode: parsedTag.buildCode, tag: input.latestTag }
  }

  const tagHash = withWorktree(input.repoRoot, input.latestTag, (dir) =>
    computeFingerprintInDir(join(dir, 'apps/mobile'), input.platform, input.track),
  )
  if (tagHash === input.fingerprint) {
    return { source: 'tag-fingerprint', buildCode: parsedTag.buildCode, tag: input.latestTag }
  }
  return null
}

async function main(): Promise<void> {
  const repoRoot = resolve(import.meta.dirname, '..')
  const { track, ref, platforms, json } = parseCliArgs(process.argv.slice(2))
  const targetSha = git(repoRoot, ['rev-parse', `${ref}^{commit}`])
  const headSha = git(repoRoot, ['rev-parse', 'HEAD'])
  const checkoutBuildCode = parseBuildCodeSource(
    git(repoRoot, ['show', `${targetSha}:apps/mobile/build-code.js`]),
  )
  const allTags = git(repoRoot, ['tag', '-l', 'mobile/*/v*', '--sort=-v:refname'])
    .split('\n')
    .filter(Boolean)

  const manifests = await Promise.all([
    fetchMobileUpdateManifest({ platform: 'android', track: 'alpha' }),
    fetchMobileUpdateManifest({ platform: 'android', track: 'stable' }),
    fetchMobileUpdateManifest({ platform: 'ios', track: 'alpha' }),
    fetchMobileUpdateManifest({ platform: 'ios', track: 'stable' }),
  ])
  const publishedMap = {
    'android:alpha': manifests[0]?.buildCode ?? null,
    'android:stable': manifests[1]?.buildCode ?? null,
    'ios:alpha': manifests[2]?.buildCode ?? null,
    'ios:stable': manifests[3]?.buildCode ?? null,
  }
  let highestGlobalBuildCode = Math.max(
    0,
    ...Object.values(publishedMap).filter((v): v is number => v !== null),
  )
  for (const p of ['android-alpha', 'android', 'ios-alpha', 'ios']) {
    highestGlobalBuildCode = Math.max(
      highestGlobalBuildCode,
      highestShippedBuildCode(null, allTags, p),
    )
  }

  const env: NodeJS.ProcessEnv = { ...process.env }
  if (track === 'alpha') env.APP_VARIANT = 'alpha'
  else delete env.APP_VARIANT

  const computeTargetFingerprints = (
    needed: MobileUpdatePlatform[],
  ): Record<MobileUpdatePlatform, string> => {
    const out = {} as Record<MobileUpdatePlatform, string>
    if (needed.length === 0) return out
    if (targetSha === headSha) {
      for (const p of needed) out[p] = computeFingerprintInDir(join(repoRoot, 'apps/mobile'), p, track)
      return out
    }
    return withWorktree(repoRoot, targetSha, (dir) => {
      for (const p of needed) out[p] = computeFingerprintInDir(join(dir, 'apps/mobile'), p, track)
      return out
    })
  }

  const prep = platforms.map((platform) => {
    const prefix = mobileTagPrefix(platform, track)
    const channel = mobileEasChannel(platform, track)
    const latestTag = allTags.find((t) => parseMobileBuildTag(t, prefix) !== null) ?? null
    const baseline = resolveBaseline(repoRoot, channel, latestTag, env)
    const range = baseline ? `${baseline}..${targetSha}` : targetSha
    const rawLog = git(repoRoot, [
      'log',
      '--oneline',
      '--no-decorate',
      range,
      '--',
      ...MOBILE_CLOSURE_PATHSPECS,
    ])
    const commits = rawLog ? rawLog.split('\n').filter(Boolean) : []
    return { platform, prefix, channel, latestTag, baseline, commits }
  })

  const fingerprints = computeTargetFingerprints(
    prep.filter((item) => item.commits.length > 0).map((item) => item.platform),
  )

  const decisions: PlatformDecision[] = []
  for (const item of prep) {
    const publishedTrackCode = publishedMap[`${item.platform}:${track}`]
    const highestTrackBuildCode = highestShippedBuildCode(publishedTrackCode, allTags, item.prefix)
    if (item.commits.length === 0) {
      decisions.push(
        decidePlatformRelease({
          platform: item.platform,
          track,
          baseline: item.baseline,
          commits: [],
          fingerprint: '',
          runtimeMatch: null,
          checkoutBuildCode,
          highestTrackBuildCode,
          highestGlobalBuildCode,
        }),
      )
      continue
    }
    const fingerprint = fingerprints[item.platform]
    const runtimeMatch = await resolveRuntimeMatch({
      repoRoot,
      platform: item.platform,
      track,
      channel: item.channel,
      targetSha,
      fingerprint,
      latestTag: item.latestTag,
      prefix: item.prefix,
      env,
    })
    decisions.push(
      decidePlatformRelease({
        platform: item.platform,
        track,
        baseline: item.baseline,
        commits: item.commits,
        fingerprint,
        runtimeMatch,
        checkoutBuildCode,
        highestTrackBuildCode,
        highestGlobalBuildCode,
      }),
    )
  }

  if (json) {
    console.log(JSON.stringify({ track, ref: targetSha, checkoutBuildCode, decisions }, null, 2))
  } else {
    for (const d of decisions) console.log(formatPlatformDecision(d))
  }
}

if (process.argv[1]?.endsWith('decide-mobile-release.ts')) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
