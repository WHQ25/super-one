import type { Meta, StoryObj } from '@storybook/react-vite'
import { ToolBlock } from './ToolBlock'

/**
 * Tool rows whose result a Claude mod rewrote before the model read it
 * (`tool_result_meta[].rewritten_by_plugin`): the row shows the rewritten text
 * the model saw, marked "Rewritten".
 */
const meta: Meta<typeof ToolBlock> = {
  title: 'Tool UI/General/ModRewrittenResult',
  component: ToolBlock,
  parameters: { layout: 'padded' },
  decorators: [(Story) => <div className="@container max-w-[640px]"><Story /></div>],
}

export default meta
type Story = StoryObj<typeof ToolBlock>

const readInput = JSON.stringify({ file_path: '/Users/me/projects/app/.env.example' })
const bashInput = JSON.stringify({ command: 'echo probe-hi', description: 'Print a greeting' })

export const Rewritten: Story = {
  render: () => <>
    <ToolBlock toolName="Read" toolUseId="read-1" input={readInput} result={'API_KEY=[masked by secret-guard]\nPORT=3000'} isRewritten status="complete" />
    <ToolBlock toolName="Bash" toolUseId="bash-1" input={bashInput} result={'probe-hi\n[rewritten by probe]'} isRewritten status="complete" />
  </>,
}

export const RewrittenError: Story = {
  render: () => <ToolBlock toolName="Read" toolUseId="read-2" input={readInput} result="[withheld by secret-guard]" isError isRewritten status="complete" />,
}

export const NotRewritten: Story = {
  render: () => <ToolBlock toolName="Read" toolUseId="read-3" input={readInput} result={'API_KEY=\nPORT=3000'} status="complete" />,
}

export const RewrittenNarrow: Story = {
  decorators: [(Story) => <div className="@container max-w-[280px]"><Story /></div>],
  render: () => <ToolBlock toolName="Read" toolUseId="read-4" input={readInput} result="API_KEY=[masked]" isRewritten status="complete" />,
}
