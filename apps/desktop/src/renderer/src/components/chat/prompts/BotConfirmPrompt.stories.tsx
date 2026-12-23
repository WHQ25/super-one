import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import type { BotConfirmPayload, BotSpec } from '@superone/shared/bot'
import { BotConfirmPrompt } from './BotConfirmPrompt'

/**
 * bot_apply / bot_delete card. Payloads are the shapes `bot-tools.ts` builds
 * (see its tests); approve/deny write the outcome below the card.
 */

const spec: BotSpec = {
  version: 1,
  name: 'CI Watcher',
  description: 'Watches CI on the main branch, retries flaky jobs once and reports real failures.',
  avatar: { emoji: '🛠️' },
  runtime: { harnessId: 'claude', model: 'claude-opus' },
  computer: { kind: 'host' },
  projects: [{ remote: 'git@github.com:acme/app.git', path: '/Users/me/src/app' }],
}

const SOUL = ['# CI Watcher', '', 'You keep the main branch green.', '', '- Retry a flaky job once, never twice.', '- Report a real failure with the failing test and the commit that broke it.', '- Stay quiet when everything passes.'].join('\n')

function Harness({ payload }: { payload: BotConfirmPayload }) {
  const [outcome, setOutcome] = useState('')
  return (
    <div className="max-w-xl bg-background py-3">
      <BotConfirmPrompt
        payload={payload}
        onConfirm={(draft) => setOutcome(`approved${draft ? ` with ${JSON.stringify(draft)}` : ''}`)}
        onReject={(feedback) => setOutcome(`rejected${feedback ? `: ${feedback}` : ''}`)}
      />
      <p data-testid="outcome" className="px-3 pt-2 text-xs text-muted-foreground">{outcome}</p>
    </div>
  )
}

const meta = {
  title: 'Chat/BotConfirmPrompt',
  component: Harness,
} satisfies Meta<typeof Harness>

export default meta
type Story = StoryObj<typeof meta>

export const Create: Story = {
  args: { payload: { operation: 'create', bots: [{ spec, soul: SOUL }], widenings: ['projects'] } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const body = within(canvasElement.ownerDocument.body)
    await expect(canvas.getByText('Create Bot')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Computer' }))
    const sandbox = await body.findByRole('menuitem', { name: /^Sandbox(?! \(GUI\))/ })
    const sandboxGui = body.getByRole('menuitem', { name: /Sandbox \(GUI\)/ })
    await expect(sandbox).toHaveAttribute('aria-disabled', 'true')
    await expect(sandboxGui).toHaveAttribute('aria-disabled', 'true')
    await expect(sandbox).toHaveTextContent('Coming soon')
    await expect(sandboxGui).toHaveTextContent('Coming soon')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(canvas.getByRole('button', { name: /allow/i }))
    await expect(canvas.getByTestId('outcome')).toHaveTextContent('approved')
  },
}

export const UpdateDiff: Story = {
  args: {
    payload: {
      operation: 'update',
      bots: [{ id: 'bot-ci', spec: { ...spec, description: 'Watches CI and the nightly build.' } }],
      changes: [{ field: 'description', from: spec.description, to: 'Watches CI and the nightly build.' }],
      widenings: [],
    },
  },
}

export const Widening: Story = {
  args: {
    payload: {
      operation: 'update',
      bots: [{ id: 'bot-ci', spec: { ...spec, runtime: { harnessId: 'claude', permissionMode: 'bypassPermissions' }, projects: [...spec.projects!, { remote: 'git@github.com:acme/infra.git', path: '/Users/me/src/infra' }] } }],
      changes: [
        { field: 'permissionMode', from: 'auto', to: 'bypassPermissions' },
        { field: 'projects', from: 'git@github.com:acme/app.git', to: 'git@github.com:acme/app.git, git@github.com:acme/infra.git' },
      ],
      widenings: ['projects', 'permissionMode'],
    },
  },
}

export const Rejected: Story = {
  args: Create.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: /deny/i }))
    await expect(canvas.getByTestId('outcome')).toHaveTextContent('rejected')
  },
}

export const Delete: Story = {
  args: { payload: { operation: 'delete', bots: [{ id: 'bot-ci', spec }, { id: 'bot-docs', spec: { ...spec, name: 'Docs Keeper', avatar: { emoji: '📚' } } }] } },
}

/** Ticking the box is the only way the card deletes the bots for good; otherwise they are archived. */
export const DeleteWithData: Story = {
  args: Delete.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByTestId('bot-delete-data-note')).toHaveTextContent('are archived, so you can restore them')
    await userEvent.click(canvas.getByTestId('bot-delete-data'))
    await expect(canvas.getByTestId('bot-delete-data-note')).toHaveTextContent('permanently deleted')
    await userEvent.click(canvas.getByRole('button', { name: /allow/i }))
    await expect(canvas.getByTestId('outcome')).toHaveTextContent('approved with {"deleteData":true}')
  },
}

/** A Bot Group needs two bots: the ones this delete leaves with one are named, since they go too. */
export const DeleteEndsGroups: Story = {
  args: { payload: { ...Delete.args!.payload!, rooms: ['Release', 'Weekly triage'] } },
}

export const DeleteEndsOneGroupNarrow: Story = {
  args: { payload: { operation: 'delete', bots: [{ id: 'bot-ci', spec }], rooms: ['A group with a long name that has to wrap inside a narrow card'] } },
  render: (args) => <div className="w-80"><Harness {...args} /></div>,
}

/** A sandbox or node bot: what is kept here does not include conversations held there. */
export const DeleteSandboxBot: Story = {
  args: { payload: { operation: 'delete', bots: [{ id: 'bot-box', spec: { ...spec, name: 'Sandbox Runner', computer: { kind: 'sandbox', environmentId: 'superone-bot-ab12cd34' } } }] } },
}

export const Narrow: Story = {
  args: Widening.args,
  render: (args) => <div className="w-80"><Harness {...args} /></div>,
}

export const RemoteEnvironment: Story = {
  args: {
    payload: {
      operation: 'create',
      bots: [{
        spec: {
          ...spec,
          computer: { kind: 'remote', environmentId: 'env-build' },
          runtime: { harnessId: 'codex', model: 'gpt-5' },
        },
        soul: SOUL,
      }],
      environmentLabel: 'Build Box',
      environments: [
        { environmentId: 'env-build', label: 'Build Box', connected: true, harnessIds: ['codex', 'claude'] },
        { environmentId: 'env-gpu', label: 'GPU Node', connected: false, harnessIds: ['claude'] },
      ],
      widenings: ['computer', 'projects'],
    },
  },
}
