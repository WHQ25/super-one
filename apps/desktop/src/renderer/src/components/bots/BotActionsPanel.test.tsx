// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { BotBehaviorsView } from '@superone/shared/bot-program'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'
import { BotActionsPanel } from './BotActionsPanel'

afterEach(() => {
  cleanup()
})

const VIEW: BotBehaviorsView = {
  botId: 'bot-ci',
  homePath: '/bots/bot-ci',
  behaviorsDir: '/bots/bot-ci/behaviors',
  actionsDir: '/bots/bot-ci/actions',
  pipelinePath: '/bots/bot-ci/behaviors/pipeline.json',
  reviewEnabled: true,
  skillCount: 1,
  pipeline: { message_received: [], session_settled: [] },
  behaviors: [],
  logs: [],
  actions: [
    {
      name: 'ping',
      displayName: 'Ping check',
      description: 'Verify the action runner is responsive.',
      file: 'ping.ts',
      absPath: '/bots/bot-ci/actions/ping.ts',
      source: 'export async function run() { return { ok: true } }\n',
      testFile: 'ping.test.ts',
      testAbsPath: '/bots/bot-ci/actions/ping.test.ts',
      testSource: 'export async function test(t) { t.ok(true) }\n',
      lastTestOk: true,
    },
    {
      name: 'build-report',
      displayName: 'Build report',
      description: 'Format weekly CI status into a concise summary.',
      file: 'build-report.ts',
      absPath: '/bots/bot-ci/actions/build-report.ts',
      source: 'export async function run(input) { return { summary: input?.title ?? "weekly" } }\n',
      lastTestOk: false,
      lastTestError: 'Expected 100, received 90',
    },
  ],
}

describe('BotActionsPanel', () => {
  it('shows action descriptions, code preview, and dry-run trace', async () => {
    const user = userEvent.setup()
    const dryRunBehavior = vi.fn(async () => ({
      ok: true,
      scope: 'actions' as const,
      file: 'ping.ts',
      trace: [{ kind: 'action.call' as const, target: 'ping', detail: {} }],
      durationMs: 2,
    }))
    const api = { ...botApiFixture([botFixture()]), dryRunBehavior }
    const { container } = render(<BotActionsPanel botId="bot-ci" api={api} initialView={VIEW} />)

    const detail = container.querySelector<HTMLElement>('[data-action-detail="ping"]')
    expect(detail).toBeTruthy()
    expect(within(detail!).getByText('Verify the action runner is responsive.')).toBeTruthy()
    expect(within(detail!).getByText(/export async function run/)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Dry run' }))
    expect(dryRunBehavior).toHaveBeenCalledWith('bot-ci', { scope: 'actions', file: 'ping.ts', event: {} })
    expect(await screen.findByText('Dry-run trace')).toBeTruthy()
  })

  it('switches the inspected action and filters by keyword', async () => {
    const user = userEvent.setup()
    const { container } = render(<BotActionsPanel botId="bot-ci" api={botApiFixture([botFixture()])} initialView={VIEW} />)

    await user.click(screen.getByRole('button', { name: /Build report/ }))
    const detail = container.querySelector<HTMLElement>('[data-action-detail="build-report"]')
    expect(detail).toBeTruthy()
    expect(within(detail!).getByText('Expected 100, received 90')).toBeTruthy()
    expect(within(detail!).getByText(/summary: input/)).toBeTruthy()

    const search = screen.getByRole('textbox', { name: 'Search actions…' })
    await user.type(search, 'nonexistent')
    expect(screen.getAllByText('No matching actions.').length).toBeGreaterThan(0)
  })
})
