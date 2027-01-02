import type { Meta, StoryObj } from '@storybook/react-vite'
import { useMemo, useState } from 'react'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'
import { ConfigConfirmPrompt } from './ConfigConfirmPrompt'
import type { ConfigConfirmPayload } from '@superone/shared/agent-types'
import { withWidth } from '@/components/story-helpers'

const payload: ConfigConfirmPayload = { fields: [
  { key: 'name', domain: 'credential', label: 'Name', type: 'string', currentValue: 'Team', proposedValue: 'Build service' },
  { key: 'notes', domain: 'credential', label: 'Notes', type: 'string', currentValue: '', proposedValue: 'Shared with the team' },
  { key: 'description', domain: 'custom-platform', label: 'Description', type: 'string', currentValue: '', proposedValue: 'Used for automated builds and code review.' },
] }

function keyPayload(operation: 'create' | 'update', proposedValue = ''): ConfigConfirmPayload {
  return { resource: { resource: 'ai-provider', operation, title: 'Work', subtitle: 'zhipu-cn / coding', fields: [
    { key: 'name', domain: 'ai-provider', label: 'Name', type: 'string', currentValue: operation === 'update' ? 'Team' : null, proposedValue: 'Work' },
    { key: 'secret', domain: 'ai-provider', label: 'Secret / API Key', type: 'string', secret: true, currentValue: operation === 'update' ? '***123456' : null, proposedValue },
  ] } }
}

function Review({ longContent = false, resourcePayload }: { longContent?: boolean; resourcePayload?: ConfigConfirmPayload }) {
  useMemo(() => mockIpc('app', 'getAppSettings', async () => ({ agentPreference: {}, terminalFontSize: 14, terminalFontFamily: null })), [])
  const [result, setResult] = useState('')
  const fields = payload.fields!.map((field) => field.key === 'notes' && longContent
    ? { ...field, proposedValue: 'Keep the team credential available for existing sessions.\nUse a separate credential for the build service.\nDocument the changes before applying them.' }
    : field)
  return (
    <div className="@container">
      <ConfigConfirmPrompt payload={resourcePayload ?? { fields }} onConfirm={(value) => setResult(JSON.stringify(value))} onReject={(value) => setResult(`Rejected: ${value}`)} />
      {result && <output className="whitespace-pre-wrap text-xs text-muted-foreground">{result}</output>}
    </div>
  )
}

const meta: Meta<typeof Review> = {
  title: 'Tool UI/General/ConfigConfirmPrompt',
  component: Review,
  decorators: [(Story) => <div style={{ maxWidth: 640 }}><Story /></div>],
  parameters: { layout: 'padded' },
}
export default meta
type Story = StoryObj<typeof meta>
export const Default: Story = {}
export const LongNotes: Story = { args: { longContent: true } }
export const Narrow: Story = { ...LongNotes, decorators: [withWidth(300)] }
/** A new provider whose key the agent left for the user to enter. */
export const EnterNewKey: Story = { args: { resourcePayload: keyPayload('create') } }
export const KeyFilledIn: Story = { args: { resourcePayload: keyPayload('create', 'example-key') } }
export const ReplaceKey: Story = { args: { resourcePayload: keyPayload('update') } }
export const EnterNewKeyNarrow: Story = { ...EnterNewKey, decorators: [withWidth(300)] }
