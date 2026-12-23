import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { Toaster, toast } from 'sonner'
import type { SuggestionHarnessOption } from '@superone/shared/suggestion-harness-order'
import { GroupedModelEffortSelector } from './GroupedModelEffortSelector'
import { HandoffHarnessSubmenuView, ModelSelectorFooterContext } from './HandoffHarnessSubmenu'

const HARNESSES: SuggestionHarnessOption[] = [
  { key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude Code', sessionCount: 0 },
  { key: 'codex', provider: 'codex', acpAgentId: null, label: 'Codex', sessionCount: 0 },
  { key: 'opencode', provider: 'opencode', acpAgentId: null, label: 'OpenCode', sessionCount: 0 },
  { key: 'cursor', provider: 'cursor', acpAgentId: null, label: 'Cursor', sessionCount: 0 },
  { key: 'dsh', provider: 'dsh', acpAgentId: null, label: 'DeepSeek', sessionCount: 0 },
  { key: 'acp-grok', provider: 'acp-grok', acpAgentId: 'grok-build', label: 'Grok', sessionCount: 0 },
  { key: 'acp-antigravity', provider: 'acp-antigravity', acpAgentId: 'antigravity', label: 'Antigravity', sessionCount: 0 },
]

function HandoffStory({
  options = HARNESSES,
  activeKey = 'acp-antigravity',
  disabledReason,
  effortOptions = [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
  ],
}: {
  options?: SuggestionHarnessOption[]
  activeKey?: string
  disabledReason?: string
  effortOptions?: Array<{ value: string; label: string }>
}) {
  const [modelId, setModelId] = useState('gemini-helium')
  const [effort, setEffort] = useState('high')
  const [providerId, setProviderId] = useState<string | null>('antigravity-account:1')
  return (
    <div className="flex min-h-96 items-end justify-center rounded-lg border bg-muted/20 p-6">
      <ModelSelectorFooterContext.Provider
        value={(
          <HandoffHarnessSubmenuView
            options={options}
            activeKey={activeKey}
            disabledReason={disabledReason}
            onSelect={(option) => toast.success(`Hand off to ${option.label}`)}
          />
        )}
      >
        <GroupedModelEffortSelector
          models={[
            { id: 'gemini-neon', name: 'Gemini Neon' },
            { id: 'gemini-carbon', name: 'Gemini Carbon' },
            { id: 'gemini-helium', name: 'Gemini Helium' },
            { id: 'gemini-hydrogen', name: 'Gemini Hydrogen' },
          ]}
          selectedModelId={modelId}
          onSelectModel={setModelId}
          effortOptions={effortOptions}
          selectedEffort={effort}
          onSelectEffort={setEffort}
          providers={[
            { id: 'antigravity-account:1', brand: 'antigravity', name: 'user@example.com' },
            { id: 'gemini', brand: 'gemini', name: 'Gemini' },
            { id: 'superapi', brand: 'superapi', name: 'SuperAPI' },
          ]}
          selectedProviderId={providerId}
          onSelectProvider={setProviderId}
        />
      </ModelSelectorFooterContext.Provider>
      <Toaster position="bottom-center" />
    </div>
  )
}

const meta: Meta<typeof HandoffHarnessSubmenuView> = {
  title: 'Chat/HandoffHarnessSubmenu',
  component: HandoffHarnessSubmenuView,
  parameters: { layout: 'padded' },
}

export default meta
type Story = StoryObj<typeof HandoffHarnessSubmenuView>

export const Default: Story = {
  render: () => <HandoffStory />,
}

export const ModelListOpen: Story = {
  render: () => <HandoffStory effortOptions={[]} />,
}

export const DisabledBusy: Story = {
  render: () => <HandoffStory effortOptions={[]} disabledReason="Wait until this session is idle to hand off" />,
}

export const DisabledAlreadyContinued: Story = {
  render: () => <HandoffStory effortOptions={[]} disabledReason="Already handed off to a new session" />,
}

export const NarrowLayout: Story = {
  render: () => (
    <div className="w-72">
      <HandoffStory effortOptions={[]} />
    </div>
  ),
}
