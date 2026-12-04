import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ModelFallbackMeta, ModelOption } from '@superone/shared/agent-types'
import { ModelFallbackRow } from './ModelFallbackRow'

const CATALOG: ModelOption[] = [
  { id: 'claude-opus-5', name: 'Opus 5', description: '' },
  { id: 'claude-fable-5', name: 'Fable 5', description: '' },
]

function ModelFallbackPreview({
  meta,
  width = 760,
}: {
  meta: ModelFallbackMeta
  width?: number
}) {
  return (
    <div style={{ maxWidth: width }}>
      <ModelFallbackRow meta={meta} models={CATALOG} onCopy={() => true} />
    </div>
  )
}

const sessionSwapMeta: ModelFallbackMeta = {
  trigger: 'overloaded',
  fromModel: 'claude-fable-5',
  toModel: 'claude-opus-5',
  scope: 'session',
}

const meta = {
  title: 'Chat/ModelFallbackRow',
  component: ModelFallbackRow,
  parameters: { layout: 'padded' },
  args: {
    meta: sessionSwapMeta,
    models: CATALOG,
    onCopy: () => true,
  },
} satisfies Meta<typeof ModelFallbackRow>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  render: () => <ModelFallbackPreview meta={sessionSwapMeta} />,
}

export const Narrow: Story = {
  render: () => <ModelFallbackPreview meta={sessionSwapMeta} width={380} />,
}

export const Tight: Story = {
  render: () => <ModelFallbackPreview meta={sessionSwapMeta} width={280} />,
}

export const TargetModelOnly: Story = {
  render: () => (
    <ModelFallbackPreview
      meta={{ trigger: 'server_error', toModel: 'claude-opus-5', scope: 'session' }}
    />
  ),
}

export const NoModelNamed: Story = {
  render: () => <ModelFallbackPreview meta={{ trigger: 'last_resort' }} />,
}

export const WithRefusalCategory: Story = {
  render: () => (
    <ModelFallbackPreview
      meta={{
        trigger: 'refusal',
        fromModel: 'claude-fable-5',
        toModel: 'claude-opus-5',
        scope: 'session',
        refusalCategory: 'cyber',
      }}
    />
  ),
}

export const OrphanLocalFallback: Story = {
  render: () => (
    <ModelFallbackPreview
      meta={{
        trigger: 'refusal',
        fromModel: 'claude-fable-5',
        toModel: 'claude-opus-5',
        scope: 'local',
      }}
    />
  ),
}

export const OrphanDeclinedFallback: Story = {
  render: () => (
    <ModelFallbackPreview
      meta={{
        trigger: 'refusal',
        fromModel: 'claude-fable-5',
        outcome: 'declined',
        refusalCategory: 'cyber',
      }}
    />
  ),
}
