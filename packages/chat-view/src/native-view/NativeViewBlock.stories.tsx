import type { Meta, StoryObj } from '@storybook/react-vite'
import { NativeViewBlock } from './NativeViewBlock'
import type { NativeViewSpec } from '@superone/shared/generative-ui/native-view'

const CALCULATOR_SPEC: NativeViewSpec = {
  version: 1,
  state: { principal: 10000, rate: 7, years: 20, viewTab: 'growth' },
  children: [
    {
      type: 'grid',
      children: [
        { type: 'metric', label: 'Principal', value: '{{ formatCurrency(principal) }}' },
        {
          type: 'metric',
          label: 'Projected value',
          value: '{{ formatCurrency(principal * pow(1 + rate / 100, years)) }}',
          delta: '{{ formatPercent(pow(1 + rate / 100, years) - 1, 0) }} total gain',
          tone: 'success',
        },
        {
          type: 'metric',
          label: 'Horizon',
          value: '{{ years }} yrs',
          delta: '{{ rate }}% annual',
          tone: 'info',
        },
      ],
    },
    {
      type: 'card',
      title: 'Assumptions',
      children: [
        { type: 'slider', label: 'Years', bind: 'years', min: 1, max: 40, step: 1, unit: ' yrs' },
        { type: 'slider', label: 'Annual return', bind: 'rate', min: 1, max: 15, step: 0.5, unit: '%' },
      ],
    },
    {
      type: 'tabs',
      bind: 'viewTab',
      items: [
        {
          id: 'growth',
          label: 'Growth chart',
          children: [
            {
              type: 'chart',
              chartType: 'bar',
              unit: '$',
              data: [
                { label: '5y', value: '{{ round(principal * pow(1 + rate / 100, 5)) }}' },
                { label: '10y', value: '{{ round(principal * pow(1 + rate / 100, 10)) }}' },
                { label: '15y', value: '{{ round(principal * pow(1 + rate / 100, 15)) }}' },
                { label: '{{ years }}y', value: '{{ round(principal * pow(1 + rate / 100, years)) }}', tone: 'success' },
              ],
            },
          ],
        },
        {
          id: 'breakdown',
          label: 'Comparison table',
          children: [
            {
              type: 'table',
              sortable: true,
              searchable: true,
              columns: [
                { key: 'plan', label: 'Scenario' },
                { key: 'rate', label: 'Rate', align: 'right' },
                { key: 'result', label: 'Projected', align: 'right' },
              ],
              rows: [
                { plan: 'Conservative', rate: '4%', result: '{{ formatCurrency(principal * pow(1.04, years)) }}' },
                { plan: 'Selected', rate: '{{ rate }}%', result: '{{ formatCurrency(principal * pow(1 + rate / 100, years)) }}' },
                { plan: 'Aggressive', rate: '11%', result: '{{ formatCurrency(principal * pow(1.11, years)) }}' },
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'row',
      justify: 'end',
      children: [
        {
          type: 'button',
          label: 'Reset defaults',
          action: { type: 'setState', patch: { rate: 7, years: 20 } },
        },
        {
          type: 'button',
          label: 'Explain this scenario ↗',
          variant: 'primary',
          action: { type: 'sendPrompt', text: 'Explain the risk profile of {{ rate }}% over {{ years }} years.' },
        },
      ],
    },
  ],
}

const meta = {
  title: 'Chat/Portable/NativeViewBlock',
  component: NativeViewBlock,
  parameters: { layout: 'padded' },
  args: {
    title: 'compound_interest_calculator',
    view: CALCULATOR_SPEC,
  },
} satisfies Meta<typeof NativeViewBlock>

export default meta
type Story = StoryObj<typeof meta>

export const DesktopInteractive: Story = {
  decorators: [(Story) => <div className="max-w-[740px]"><Story /></div>],
}

export const NarrowMobile: Story = {
  decorators: [(Story) => <div className="max-w-[390px]"><Story /></div>],
}

export const StreamingPreview: Story = {
  args: {
    streaming: true,
  },
  decorators: [(Story) => <div className="max-w-[740px]"><Story /></div>],
}
