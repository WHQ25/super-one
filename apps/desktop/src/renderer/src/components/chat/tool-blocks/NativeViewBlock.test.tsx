/** @vitest-environment jsdom */
import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NativeViewBlock } from '@superone/chat-view/NativeViewBlock'
import { TranscriptStateProvider } from '@superone/ui/lib/chat/transcript-state'
import { ToolBlock } from './ToolBlock'

describe('@native/ui/view declarative native widget', () => {
  it('updates computed metrics, charts, and actions live without eval and preserves slider edits during streaming', () => {
    const store = new Map<string, unknown>()
    const onSendPrompt = vi.fn()
    const onOpenLink = vi.fn()
    const baseSpec = {
      version: 1 as const,
      state: { principal: 1000, rate: 10, years: 2, activeTab: 'summary' },
      children: [
        { type: 'metric' as const, label: 'Total', value: '{{ formatCurrency(principal * pow(1 + rate / 100, years)) }}' },
        { type: 'slider' as const, label: 'Years', bind: 'years', min: 1, max: 10, step: 1, unit: 'y' },
        {
          type: 'chart' as const,
          chartType: 'bar' as const,
          data: [
            { label: 'Now', value: '{{ principal }}' },
            { label: 'Future', value: '{{ round(principal * pow(1 + rate / 100, years)) }}' },
          ],
        },
        {
          type: 'button' as const,
          label: 'Ask {{ years }}y',
          action: { type: 'sendPrompt' as const, text: 'Analyze {{ years }} years' },
        },
        {
          type: 'button' as const,
          label: 'Docs',
          action: { type: 'openLink' as const, url: 'https://example.com' },
        },
      ],
    }

    const view = render(
      <TranscriptStateProvider values={store} scope="turn">
        <NativeViewBlock
          title="compound_calc"
          toolUseId="nv-1"
          view={baseSpec}
          streaming
          onSendPrompt={onSendPrompt}
          onOpenLink={onOpenLink}
        />
      </TranscriptStateProvider>,
    )

    expect(view.container.textContent).toContain('$1,210')
    const slider = view.container.querySelector<HTMLInputElement>('input[type="range"]')!
    fireEvent.change(slider, { target: { value: '3' } })
    expect(view.container.textContent).toContain('$1,331')

    view.rerender(
      <TranscriptStateProvider values={store} scope="turn">
        <NativeViewBlock
          title="compound_calc"
          toolUseId="nv-1"
          view={{
            ...baseSpec,
            children: [...baseSpec.children, { type: 'text', value: 'Streamed note for {{ years }} years' }],
          }}
          streaming={false}
          onSendPrompt={onSendPrompt}
          onOpenLink={onOpenLink}
        />
      </TranscriptStateProvider>,
    )

    expect(view.container.querySelector<HTMLInputElement>('input[type="range"]')!.value).toBe('3')
    expect(view.container.textContent).toContain('Streamed note for 3 years')
    expect(view.container.textContent).toContain('$1,331')

    fireEvent.click(view.getByText('Ask 3y'))
    expect(onSendPrompt).toHaveBeenCalledWith('Analyze 3 years')
    fireEvent.click(view.getByText('Docs'))
    expect(onOpenLink).toHaveBeenCalledWith('https://example.com')
  })

  it('supports sortable/searchable tables, tabs, and streaming preview through ToolBlock', () => {
    const partial = '{"title":"benchmarks","template":"@native/ui/view","data":{"state":{"env":"prod"},"children":[{"type":"metric","label":"Env","value":"{{ env }}"},{"type":"table","sortable":true,"searchable":true,"columns":[{"key":"name","label":"Name"},{"key":"ms","label":"Latency","align":"right"}],"rows":[{"name":"Beta","ms":42},{"name":"Alpha","ms":12}]},{"type":"text","value":"wip'
    const { container } = render(
      <ToolBlock toolName="mcp__superone__widget_show" toolUseId="nv-stream" input={partial} status="streaming" />,
    )
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.querySelector('[data-native-widget="view"]')).not.toBeNull()
    expect(container.textContent).toContain('prod')

    const search = container.querySelector<HTMLInputElement>('input[placeholder="Filter rows..."]')!
    fireEvent.change(search, { target: { value: 'Alpha' } })
    expect(container.textContent).toContain('Alpha')
    expect(container.textContent).not.toContain('Beta')
  })
})
