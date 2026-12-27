import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import type { BotDecisionModel } from '@superone/shared/bot'
import { BUILTIN_PLATFORMS, type Credential } from '@superone/shared/platform-registry'
import { BotDecisionSelect, type BotDecisionProviderData } from './BotDecisionSelect'

const platforms = BUILTIN_PLATFORMS.filter((p) => p.id === 'typesafe' || p.id === 'openai')

const credentials: Credential[] = [
  {
    id: 'ts-1',
    platformId: 'typesafe',
    planId: 'api',
    name: 'Jev Key',
    secret: '',
    notes: '',
    sortOrder: 0,
    overrides: {
      systemone: {
        models: [
          { id: 'jev-1.13.0', name: 'Jev 1.13', tasks: ['decision'] },
          { id: 'jev-1.14.0', name: 'Jev 1.14', tasks: ['decision'] },
        ],
      },
    },
  },
  {
    id: 'oa-1',
    platformId: 'openai',
    planId: 'api',
    name: 'Work OpenAI',
    secret: '',
    notes: '',
    sortOrder: 1,
    overrides: {
      decisions: {
        models: [{ id: 'gpt-6-luna', name: 'GPT-6 Luna (Decisions)', tasks: ['decision'] }],
      },
    },
  },
]

const defaultProviders: BotDecisionProviderData = { platforms, credentials }

function Stage({
  initial,
  providers = defaultProviders,
  disabled = false,
  width = 360,
}: {
  initial?: BotDecisionModel
  providers?: BotDecisionProviderData
  disabled?: boolean
  width?: number
}) {
  const [value, setValue] = useState<BotDecisionModel | undefined>(initial)
  return (
    <div style={{ width }} className="rounded-lg border border-border bg-card p-3">
      <BotDecisionSelect value={value} providers={providers} disabled={disabled} onSelect={setValue} />
    </div>
  )
}

const meta: Meta<typeof BotDecisionSelect> = {
  title: 'Bots/BotDecisionSelect',
  component: BotDecisionSelect,
  tags: ['autodocs'],
}

export default meta
type Story = StoryObj<typeof BotDecisionSelect>

export const Off: Story = {
  render: () => <Stage />,
}

export const Selected: Story = {
  render: () => <Stage initial={{ credentialId: 'ts-1', modelId: 'jev-1.14.0' }} />,
}

export const ChooseModel: Story = {
  render: () => <Stage />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: 'System One Model' }))
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(await body.findByText('GPT-6 Luna (Decisions)'))
    await expect(canvas.getByRole('button', { name: 'System One Model' })).toHaveTextContent('GPT-6 Luna (Decisions)')
  },
}

export const EmptyProviders: Story = {
  render: () => <Stage providers={{ platforms, credentials: [] }} />,
}

export const UnavailableModel: Story = {
  render: () => <Stage initial={{ credentialId: 'deleted', modelId: 'jev-1.13.0' }} />,
}

export const Disabled: Story = {
  render: () => <Stage initial={{ credentialId: 'ts-1', modelId: 'jev-1.13.0' }} disabled />,
}

export const Narrow: Story = {
  render: () => <Stage initial={{ credentialId: 'oa-1', modelId: 'gpt-6-luna' }} width={200} />,
}
