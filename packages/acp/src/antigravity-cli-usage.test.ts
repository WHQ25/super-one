import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { antigravityAccountProviderId } from '@superone/shared/antigravity-auth'
import type { AntigravityUsageCliRun } from '@superone/runtime/usage'
import { antigravityAccountStore } from './antigravity-profile'
import {
  ANTIGRAVITY_USAGE_CLI_ARGS,
  clearAntigravityUsageCache,
  ensureAntigravityCliHome,
  parseAntigravityCliUsageOutput,
  readAntigravityRateLimits,
} from './antigravity-cli-usage'

const SAMPLE_CLI_OUTPUT = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  response: 'Quota...',
  duration_seconds: 0,
  num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.98,
              reset_time: '2026-12-08T09:35:11Z',
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.75,
              reset_time: '2026-12-02T06:51:38Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 1,
              reset_time: '1970-01-01T00:00:00Z',
            },
            {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.5,
              reset_time: '1970-01-01T00:00:00Z',
            },
          ],
        },
      ],
    },
  },
})

describe('antigravity-cli-usage', () => {
  let tempHomes: string[] = []

  const makeHome = () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-cli-usage-'))
    tempHomes.push(dir)
    return dir
  }

  beforeEach(() => {
    clearAntigravityUsageCache()
    // Only oauth-personal profiles get SSH_CONNECTION from SuperOne; a run over SSH must not leak its own.
    vi.stubEnv('SSH_CONNECTION', undefined)
  })

  afterEach(() => {
    for (const dir of tempHomes) {
      rmSync(dir, { recursive: true, force: true })
    }
    tempHomes = []
    clearAntigravityUsageCache()
    vi.unstubAllEnvs()
  })

  it('parses agy usage --json output, sorts 5h before weekly, and drops epoch zero reset times', () => {
    expect(ANTIGRAVITY_USAGE_CLI_ARGS).toEqual(['usage', '--json'])
    const windows = parseAntigravityCliUsageOutput(SAMPLE_CLI_OUTPUT)
    expect(windows).toEqual([
      {
        id: 'gemini-5h',
        label: 'Gemini · 5 Hours',
        usedPercent: expect.closeTo(25, 5),
        resetsAt: Math.floor(Date.parse('2026-12-02T06:51:38Z') / 1000),
        windowDurationMins: 300,
      },
      {
        id: 'gemini-weekly',
        label: 'Gemini · Weekly',
        usedPercent: expect.closeTo(2, 5),
        resetsAt: Math.floor(Date.parse('2026-12-08T09:35:11Z') / 1000),
        windowDurationMins: 10080,
      },
      {
        id: '3p-5h',
        label: 'Claude & GPT · 5 Hours',
        usedPercent: expect.closeTo(50, 5),
        resetsAt: null,
        windowDurationMins: 300,
      },
      {
        id: '3p-weekly',
        label: 'Claude & GPT · Weekly',
        usedPercent: expect.closeTo(0, 5),
        resetsAt: null,
        windowDurationMins: 10080,
      },
    ])

    expect(parseAntigravityCliUsageOutput(`warning line\n${SAMPLE_CLI_OUTPUT}`)).toHaveLength(4)
    expect(parseAntigravityCliUsageOutput(JSON.stringify({ status: 'ERROR', command: { name: 'usage', data: {} } }))).toBeNull()
    expect(parseAntigravityCliUsageOutput('not json')).toBeNull()
  })

  it('prepares a HOME bridge directory linking antigravity-cli to antigravity-acp', () => {
    const profileDir = makeHome()
    writeFileSync(join(profileDir, 'oauth_creds.json'), '{"refresh_token":"tok"}\n')
    const cliHome = ensureAntigravityCliHome(profileDir)
    const cliDir = join(cliHome, '.gemini', 'antigravity-cli')
    expect(existsSync(join(profileDir, 'antigravity-acp'))).toBe(true)
    expect(existsSync(join(cliHome, '.gemini', 'config'))).toBe(true)
    expect(lstatSync(cliDir).isSymbolicLink()).toBe(true)
    if (process.platform !== 'win32') {
      expect(readlinkSync(cliDir)).toBe(join(profileDir, 'antigravity-acp'))
      expect(readlinkSync(join(cliHome, '.gemini', 'oauth_creds.json'))).toBe(join(profileDir, 'oauth_creds.json'))
    }
  })

  it('isolates HOME and SSH_CONNECTION for managed accounts and skips non-OAuth or signed-out accounts', async () => {
    const customHome = makeHome()
    const store = antigravityAccountStore(customHome)

    const workPersonal = store.create({ label: 'Work Google', authMethod: 'oauth-personal' })
    const biz = store.create({
      label: 'Corp',
      authMethod: 'oauth-business',
      gcpProject: 'my-corp-proj',
      gcpLocation: 'us-central1',
    })
    const apiKeyAccount = store.create({
      label: 'API Key',
      authMethod: 'gemini-api-key',
      apiKey: 'secret',
    })
    const unsignedPersonal = store.create({ label: 'Signed Out', authMethod: 'oauth-personal' })

    mkdirSync(join(workPersonal.profileDir!, 'antigravity-acp'), { recursive: true })
    writeFileSync(
      join(workPersonal.profileDir!, 'antigravity-acp', 'acp_token.json'),
      JSON.stringify({ access_token: 'tok-work', email: 'work@example.com' }),
    )
    mkdirSync(join(biz.profileDir!, 'antigravity-acp'), { recursive: true })
    writeFileSync(
      join(biz.profileDir!, 'antigravity-acp', 'acp_token.json'),
      JSON.stringify({ access_token: 'tok-biz', email: 'biz@corp.example' }),
    )

    const runCli = vi.fn(async (_run: AntigravityUsageCliRun) => SAMPLE_CLI_OUTPUT)
    const deps = {
      customHome,
      ensurePath: async () => {},
      resolveLaunch: () => ({ command: '/usr/local/bin/agy' }),
      runCli,
    }

    await expect(readAntigravityRateLimits(false, antigravityAccountProviderId(apiKeyAccount.id), deps)).resolves.toBeNull()
    await expect(readAntigravityRateLimits(false, antigravityAccountProviderId(unsignedPersonal.id), deps)).resolves.toBeNull()
    await expect(readAntigravityRateLimits(false, 'not-an-antigravity-id', deps)).resolves.toBeNull()
    expect(runCli).not.toHaveBeenCalled()

    const workLimits = await readAntigravityRateLimits(false, antigravityAccountProviderId(workPersonal.id), deps)
    expect(workLimits?.email).toBe('work@example.com')
    expect(workLimits?.account).toBe('work@example.com')
    expect(workLimits?.windows[0]?.id).toBe('gemini-5h')
    expect(runCli).toHaveBeenCalledTimes(1)
    const workCallEnv = runCli.mock.calls[0]![0].env
    expect(workCallEnv.HOME).toBe(join(workPersonal.profileDir!, 'cli-home'))
    expect(workCallEnv.SSH_CONNECTION).toBeTruthy()

    const bizLimits = await readAntigravityRateLimits(false, antigravityAccountProviderId(biz.id), deps)
    expect(bizLimits?.email).toBe('biz@corp.example')
    expect(runCli).toHaveBeenCalledTimes(2)
    const bizCallEnv = runCli.mock.calls[1]![0].env
    expect(bizCallEnv.HOME).toBe(join(biz.profileDir!, 'cli-home'))
    expect(bizCallEnv.GOOGLE_CLOUD_PROJECT).toBe('my-corp-proj')
    expect(bizCallEnv.GOOGLE_CLOUD_LOCATION).toBe('us-central1')
    expect(bizCallEnv.SSH_CONNECTION).toBeUndefined()

    const defaultLimits = await readAntigravityRateLimits(false, null, deps)
    expect(defaultLimits?.windows).toHaveLength(4)
    expect(runCli).toHaveBeenCalledTimes(3)
    const defaultCallEnv = runCli.mock.calls[2]![0].env
    expect(defaultCallEnv.HOME).not.toContain('cli-home')
  })

  it('detaches an old CLI read when the login changes', async () => {
    let finish!: (value: string | null) => void
    const runCli = vi.fn<() => Promise<string | null>>()
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValue(SAMPLE_CLI_OUTPUT)
    const deps = {
      customHome: makeHome(), ensurePath: async () => {},
      resolveLaunch: () => ({ command: '/bin/agy' }), runCli,
    }
    const first = readAntigravityRateLimits(false, null, deps)
    await vi.waitFor(() => expect(runCli).toHaveBeenCalledTimes(1))
    clearAntigravityUsageCache()
    const second = readAntigravityRateLimits(false, null, deps)
    finish(null)
    await first
    expect((await second)?.windows).toHaveLength(4)
    expect((await readAntigravityRateLimits(false, null, deps))?.windows).toHaveLength(4)
    expect(runCli).toHaveBeenCalledTimes(2)
  })

  it('coalesces concurrent reads, caches results, and refreshes when forced', async () => {
    const customHome = makeHome()
    let nowMs = 1_000_000
    let resolveCli!: (value: string | null) => void
    const runCli = vi.fn(() => new Promise<string | null>((resolve) => {
      resolveCli = resolve
    }))
    const deps = {
      customHome,
      now: () => nowMs,
      ensurePath: async () => {},
      resolveLaunch: () => ({ command: '/usr/local/bin/agy' }),
      runCli,
    }

    const first = readAntigravityRateLimits(false, null, deps)
    const second = readAntigravityRateLimits(false, null, deps)
    await vi.waitFor(() => expect(runCli).toHaveBeenCalledTimes(1))

    resolveCli(SAMPLE_CLI_OUTPUT)
    const [r1, r2] = await Promise.all([first, second])
    expect(r1).toEqual(r2)

    await readAntigravityRateLimits(false, null, deps)
    expect(runCli).toHaveBeenCalledTimes(1)

    nowMs += 60_000
    const forced = readAntigravityRateLimits(true, null, deps)
    await vi.waitFor(() => expect(runCli).toHaveBeenCalledTimes(2))
    resolveCli(SAMPLE_CLI_OUTPUT)
    await forced
  })
})
