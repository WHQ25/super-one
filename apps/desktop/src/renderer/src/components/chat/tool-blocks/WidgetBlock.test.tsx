/** @vitest-environment jsdom */
import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { WidgetData } from '@superone/shared/generative-ui/types'
import { buildWidgetSrcdoc, sanitizeWidgetState, WIDGET_STATE_MAX_BYTES } from '@superone/shared/generative-ui/widget-srcdoc'
import { TranscriptStateProvider } from '@superone/ui/lib/chat/transcript-state'
import { WidgetBlock } from './WidgetBlock'

function widget(overrides: Partial<WidgetData> = {}): WidgetData {
  return { title: 'probe', widget_code: '<div>hi</div>', width: 800, height: 300, isSVG: false, ...overrides }
}

function renderIframe(data = widget()): HTMLIFrameElement {
  const { container } = render(<WidgetBlock data={data} />)
  const iframe = container.querySelector('iframe')
  if (!iframe) throw new Error('widget iframe did not render')
  return iframe
}

describe('widget iframe origin isolation', () => {
  it('returns unified composer values only to the opening iframe and settles a live document on reset', async () => {
    let finish!: (value: { status: 'submitted'; values: { notes: string } }) => void
    const ports = { open: vi.fn(() => new Promise<{ status: 'submitted'; values: { notes: string } }>(resolve => { finish = resolve })), release: vi.fn() }
    const { container } = render(<WidgetBlock data={widget()} composerPorts={ports} />)
    const frame = container.querySelector('iframe')!.contentWindow!, reply = vi.spyOn(frame, 'postMessage')
    const payload = { type: 'widget-composer-open', id: 'own', spec: { title: 'Notes' }, output: 'caller' }
    window.dispatchEvent(new MessageEvent('message', { source: window, data: payload }))
    expect(ports.open).not.toHaveBeenCalled()
    window.dispatchEvent(new MessageEvent('message', { source: frame, data: payload }))
    expect(ports.open).toHaveBeenCalledWith({ viewId: expect.any(String), localId: 'own', spec: payload.spec, output: 'caller' })
    expect(reply).not.toHaveBeenCalled()
    finish({ status: 'submitted', values: { notes: 'private' } })
    await waitFor(() => expect(reply).toHaveBeenCalledWith({ type: 'widget-composer-result', id: 'own', outcome: { status: 'submitted', values: { notes: 'private' } } }, '*'))
    window.dispatchEvent(new MessageEvent('message', { source: frame, data: { ...payload, id: 'reset' } }))
    window.dispatchEvent(new MessageEvent('message', { source: frame, data: { type: 'widget-ready' } }))
    expect(reply).toHaveBeenCalledWith({ type: 'widget-composer-result', id: 'reset', outcome: { status: 'cancelled', reason: 'owner_disposed' } }, '*')
    const count = reply.mock.calls.length
    finish({ status: 'submitted', values: { notes: 'late' } })
    await Promise.resolve()
    expect(reply).toHaveBeenCalledTimes(count)
  })
  it('sandboxes the widget without allow-same-origin so its script cannot reach host globals', () => {
    expect(renderIframe().getAttribute('sandbox')).toBe('allow-scripts')
  })

  it('keeps the bridge free of parent-document access so it survives an opaque origin', () => {
    const srcdoc = renderIframe().getAttribute('srcdoc') ?? ''
    expect(srcdoc).not.toContain('parent.document')
  })

  it('still ships the postMessage bridge the host relies on', () => {
    const srcdoc = renderIframe().getAttribute('srcdoc') ?? ''
    expect(srcdoc).toContain('widget-resize')
    expect(srcdoc).toContain('widget-sendPrompt')
    expect(srcdoc).toContain('window.requestInput')
  })

  it('accepts input requests only from its own iframe and replies without exposing answers', async () => {
    const onRequestInput = vi.fn().mockResolvedValue(undefined)
    const { container } = render(<WidgetBlock data={widget()} onRequestInput={onRequestInput} />)
    const frame = container.querySelector('iframe')!.contentWindow!
    const reply = vi.spyOn(frame, 'postMessage')
    const spec = { title: 'Notes', requestedSchema: { type: 'object', properties: { notes: { type: 'string' } } } }
    window.dispatchEvent(new MessageEvent('message', { source: window, data: { type: 'widget-requestInput', requestId: 'foreign', spec } }))
    expect(onRequestInput).not.toHaveBeenCalled()
    window.dispatchEvent(new MessageEvent('message', { source: frame, data: { type: 'widget-requestInput', requestId: 'own', spec } }))
    await waitFor(() => expect(reply).toHaveBeenCalledWith({ type: 'widget-input-result', requestId: 'own' }, '*'))
    expect(onRequestInput).toHaveBeenCalledExactlyOnceWith(spec)
  })

  it('reports host admission failures to the requesting iframe', async () => {
    const { container } = render(<WidgetBlock data={widget()} onRequestInput={async () => { throw new Error('Unsupported schema') }} />)
    const frame = container.querySelector('iframe')!.contentWindow!
    const reply = vi.spyOn(frame, 'postMessage')
    window.dispatchEvent(new MessageEvent('message', { source: frame, data: { type: 'widget-requestInput', requestId: 'bad', spec: {} } }))
    await waitFor(() => expect(reply).toHaveBeenCalledWith({ type: 'widget-input-result', requestId: 'bad', error: 'Unsupported schema' }, '*'))
  })

  it('sends resolved host theme vars to desktop widget iframes on ready', () => {
    document.documentElement.style.setProperty('--card', 'rgb(20, 20, 20)')
    document.documentElement.style.setProperty('--muted', 'rgb(40, 40, 40)')
    document.documentElement.style.setProperty('--foreground', 'rgb(245, 245, 245)')
    const view = render(<WidgetBlock data={widget()} />)
    try {
      const frame = view.container.querySelector('iframe')!.contentWindow!
      const reply = vi.spyOn(frame, 'postMessage')
      window.dispatchEvent(new MessageEvent('message', { source: frame, data: { type: 'widget-ready' } }))
      expect(reply).toHaveBeenCalledWith(expect.objectContaining({
        type: 'widget-theme',
        vars: expect.objectContaining({
          '--color-background-primary': 'rgb(20, 20, 20)',
          '--color-background-secondary': 'rgb(40, 40, 40)',
          '--color-text-primary': 'rgb(245, 245, 245)',
        }),
      }), '*')
    } finally {
      view.unmount()
      document.documentElement.style.removeProperty('--card')
      document.documentElement.style.removeProperty('--muted')
      document.documentElement.style.removeProperty('--foreground')
    }
  })

  it('streams sanitized patches into a single persistent sandbox iframe and finalizes without reloading', () => {
    const view = render(
      <WidgetBlock data={widget({ widget_code: '<img src="x" onerror="alert(1)"><div onclick="evil()">hi</div>' })} streaming />,
    )
    const iframe = view.container.querySelector('iframe')!
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts')
    const shellSrcdoc = iframe.getAttribute('srcdoc')!
    expect(shellSrcdoc).toContain('__so_stream_root')
    const post = vi.spyOn(iframe.contentWindow!, 'postMessage')

    act(() => {
      window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: { type: 'widget-ready' } }))
    })
    const patchCall = post.mock.calls.find(([msg]) => msg?.type === 'widget-stream-patch')
    expect(patchCall?.[0].html).toContain('hi')
    expect(patchCall?.[0].html).not.toContain('onerror')
    expect(patchCall?.[0].html).not.toContain('onclick')

    view.rerender(
      <WidgetBlock data={widget({ widget_code: '<div id="done">final</div><script>window.x=1</script>' })} streaming={false} />,
    )
    expect(view.container.querySelector('iframe')).toBe(iframe)
    expect(iframe.getAttribute('srcdoc')).toBe(shellSrcdoc)
    const finalizeCall = post.mock.calls.find(([msg]) => msg?.type === 'widget-stream-finalize')
    expect(finalizeCall?.[0]).toEqual({
      type: 'widget-stream-finalize',
      html: '<div id="done">final</div>',
      scripts: [{ code: 'window.x=1' }],
    })
  })

  it('opens a hover popover on the CSP shield to allow and revoke blocked origins for this widget', () => {
    const store = new Map<string, unknown>()
    const { container } = render(
      <TranscriptStateProvider values={store} scope="turn">
        <WidgetBlock data={widget({ widget_code: '<script src="https://api.example.com/sdk.js"></script><div>ok</div>' })} toolUseId="w-csp" />
      </TranscriptStateProvider>,
    )
    const iframe = container.querySelector('iframe')!
    expect(iframe.getAttribute('srcdoc')).toContain("connect-src 'none'")
    expect(iframe.getAttribute('srcdoc')).not.toContain('<script src="https://api.example.com/sdk.js"')
    expect(iframe.getAttribute('srcdoc')).toContain('var staticBlocked=["https://api.example.com/sdk.js"]')

    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: iframe.contentWindow,
        data: { type: 'widget-csp-violation', directive: 'connect-src', blockedUri: 'https://api.example.com/data' },
      }))
    })
    const trigger = container.querySelector<HTMLElement>('[data-widget-csp-warning]')!
    expect(trigger).not.toBeNull()
    expect(trigger.textContent).toContain('1')
    expect(trigger.className).toContain('text-emerald-600')

    fireEvent.mouseEnter(trigger.parentElement!)
    const allowBtn = container.querySelector<HTMLButtonElement>('[data-widget-csp-allow="https://api.example.com"]')!
    expect(allowBtn).not.toBeNull()
    fireEvent.click(allowBtn)

    const updatedSrcdoc = container.querySelector('iframe')!.getAttribute('srcdoc')!
    expect(updatedSrcdoc).toContain('connect-src https://api.example.com')
    expect(updatedSrcdoc).toContain('<script src="https://api.example.com/sdk.js"')
    expect(container.querySelector('[data-widget-csp-warning]')).toBeNull()
    expect(container.querySelector('[data-widget-csp-allowed]')?.className).toContain('text-amber-500')
    expect(container.querySelector('[data-embedded-tool-header]')?.getAttribute('data-collapsed')).toBeNull()

    const revokeBtn = container.querySelector<HTMLButtonElement>('[data-widget-csp-revoke="https://api.example.com"]')!
    expect(revokeBtn).not.toBeNull()
    fireEvent.click(revokeBtn)
    expect(container.querySelector('iframe')!.getAttribute('srcdoc')).toContain("connect-src 'none'")
  })

  it('waits for first widget-resize after load before revealing the iframe and falls back on timeout', () => {
    vi.useFakeTimers()
    try {
      const { container } = render(<WidgetBlock data={widget()} />)
      const iframe = container.querySelector('iframe')!
      expect(iframe.style.visibility).toBe('hidden')
      fireEvent.load(iframe)
      expect(iframe.style.visibility).toBe('hidden')
      act(() => {
        window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: { type: 'widget-resize', height: 420 } }))
      })
      expect(iframe.style.visibility).not.toBe('hidden')
      expect(iframe.style.height).toBe('420px')

      const second = render(<WidgetBlock data={widget({ title: 'probe_timeout' })} />)
      const secondIframe = second.container.querySelector('iframe')!
      fireEvent.load(secondIframe)
      expect(secondIframe.style.visibility).toBe('hidden')
      act(() => { vi.advanceTimersByTime(300) })
      expect(secondIframe.style.visibility).not.toBe('hidden')
    } finally {
      vi.useRealTimers()
    }
  })

  it('persists widget state across unmount/remount without reloading the active iframe', () => {
    const store = new Map<string, unknown>()
    const first = render(
      <TranscriptStateProvider values={store} scope="turn">
        <WidgetBlock data={widget()} toolUseId="w-state" />
      </TranscriptStateProvider>,
    )
    const iframe = first.container.querySelector('iframe')!
    const initialSrcdoc = iframe.getAttribute('srcdoc')!
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: iframe.contentWindow,
        data: { type: 'widget-state-set', state: { tab: 'metrics', years: 15 } },
      }))
    })
    expect(first.container.querySelector('iframe')!.getAttribute('srcdoc')).toBe(initialSrcdoc)
    first.unmount()

    const second = render(
      <TranscriptStateProvider values={store} scope="turn">
        <WidgetBlock data={widget()} toolUseId="w-state" />
      </TranscriptStateProvider>,
    )
    const restoredSrcdoc = second.container.querySelector('iframe')!.getAttribute('srcdoc')!
    expect(restoredSrcdoc).toContain('{"tab":"metrics","years":15}')
    const secondFrame = second.container.querySelector('iframe')!.contentWindow!
    const reply = vi.spyOn(secondFrame, 'postMessage')
    window.dispatchEvent(new MessageEvent('message', { source: secondFrame, data: { type: 'widget-ready' } }))
    expect(reply).toHaveBeenCalledWith({ type: 'widget-state-restore', state: { tab: 'metrics', years: 15 } }, '*')
  })

  it('ships .so-* utility classes, safely escapes initialState, and enforces state size limit', () => {
    const doc = buildWidgetSrcdoc('<div class="so-card"><div class="so-kpi"></div></div>', false, {
      initialState: { note: '</script><script>alert(1)</script>' },
    })
    expect(doc).toContain('.so-card')
    expect(doc).toContain('.so-kpi')
    expect(doc).toContain('widget-state-set')
    expect(doc).not.toContain('</script><script>alert(1)</script>')
    expect(sanitizeWidgetState({ huge: 'x'.repeat(WIDGET_STATE_MAX_BYTES + 1) })).toEqual({ ok: false })
  })
})
