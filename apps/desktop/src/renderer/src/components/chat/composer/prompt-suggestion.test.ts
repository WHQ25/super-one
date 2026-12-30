/** @vitest-environment jsdom */

import { describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { DecorationSet } from '@tiptap/pm/view'
import StarterKit from '@tiptap/starter-kit'
import { PromptSuggestion, type PromptSuggestionStorage } from './prompt-suggestion'
import { patchExtensionStorage } from './chat-input/extension-storage'

function mountEditor(patch: Partial<PromptSuggestionStorage>) {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [StarterKit, PromptSuggestion],
    content: '',
  })
  patchExtensionStorage<PromptSuggestionStorage>(editor, 'promptSuggestion', patch)
  editor.view.dispatch(editor.state.tr)
  return editor
}

describe('PromptSuggestion', () => {
  it('renders Tab and Click badge labels and accepts on primary click', () => {
    const onAccept = vi.fn()
    const editor = mountEditor({ suggestion: 'Run tests', onAccept })

    const accept = editor.view.dom.querySelector('.prompt-suggestion-accept') as HTMLElement
    expect(accept).not.toBeNull()
    expect(accept.classList.contains('is-interactive')).toBe(true)
    expect(accept.getAttribute('role')).toBe('button')
    expect(accept.getAttribute('aria-label')).toBe('Run tests')
    expect(accept.querySelector('.prompt-suggestion-badge-tab')?.textContent).toBe('Tab')
    expect(accept.querySelector('.prompt-suggestion-badge-click')?.textContent).toBe('Click')

    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    accept.dispatchEvent(event)

    expect(onAccept).toHaveBeenCalledTimes(1)
    expect(onAccept).toHaveBeenCalledWith('Run tests')
    expect(event.defaultPrevented).toBe(true)

    editor.destroy()
  })

  it('does not accept when clicking the mod hint line', () => {
    const onAccept = vi.fn()
    const editor = mountEditor({
      suggestion: 'Run tests',
      hint: 'Ctrl+R replays the last turn',
      onAccept,
    })

    const hint = editor.view.dom.querySelector('.prompt-suggestion-hint') as HTMLElement
    expect(hint).not.toBeNull()
    expect(hint.closest('.prompt-suggestion-accept')).toBeNull()

    hint.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    expect(onAccept).not.toHaveBeenCalled()

    editor.destroy()
  })

  it('stays non-interactive when onAccept is null', () => {
    const editor = mountEditor({ suggestion: 'Run tests', onAccept: null })

    const accept = editor.view.dom.querySelector('.prompt-suggestion-accept') as HTMLElement
    expect(accept.classList.contains('is-interactive')).toBe(false)
    expect(accept.getAttribute('role')).toBeNull()

    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    accept.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)

    editor.destroy()
  })

  it('ignores non-primary button clicks', () => {
    const onAccept = vi.fn()
    const editor = mountEditor({ suggestion: 'Run tests', onAccept })

    const accept = editor.view.dom.querySelector('.prompt-suggestion-accept') as HTMLElement
    accept.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 2 }))
    expect(onAccept).not.toHaveBeenCalled()

    editor.destroy()
  })

  it('stops primary pointer events on the accept target only', () => {
    const onAccept = vi.fn()
    const editor = mountEditor({
      suggestion: 'Run tests',
      hint: 'Ctrl+R replays the last turn',
      onAccept,
    })

    const plugin = editor.state.plugins.find((p) => (p as { key?: string }).key?.startsWith('promptSuggestion$'))
    const decorations = plugin?.props.decorations?.call(plugin, editor.state)
    const widget = decorations instanceof DecorationSet ? decorations.find()[0] : undefined
    const stopEvent = (widget as { spec?: { stopEvent?: (e: Event) => boolean } } | undefined)?.spec?.stopEvent
    expect(stopEvent).toBeTypeOf('function')

    const accept = editor.view.dom.querySelector('.prompt-suggestion-accept') as HTMLElement
    const hint = editor.view.dom.querySelector('.prompt-suggestion-hint') as HTMLElement

    const primaryDown = new MouseEvent('mousedown', { button: 0 })
    Object.defineProperty(primaryDown, 'target', { value: accept })
    expect(stopEvent?.(primaryDown)).toBe(true)

    const rightDown = new MouseEvent('mousedown', { button: 2 })
    Object.defineProperty(rightDown, 'target', { value: accept })
    expect(stopEvent?.(rightDown)).toBe(false)

    const hintDown = new MouseEvent('mousedown', { button: 0 })
    Object.defineProperty(hintDown, 'target', { value: hint })
    expect(stopEvent?.(hintDown)).toBe(false)

    editor.destroy()
  })

  it('renders a custom translated click label', () => {
    const editor = mountEditor({ suggestion: '运行测试', clickLabel: '点击', onAccept: vi.fn() })

    expect(editor.view.dom.querySelector('.prompt-suggestion-badge-click')?.textContent).toBe('点击')

    editor.destroy()
  })
})
