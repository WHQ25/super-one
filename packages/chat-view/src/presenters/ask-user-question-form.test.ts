// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { AskUserQuestionRequest } from '@superone/shared/agent-types'
import { codexAsyncQuestionRequest } from '@superone/shared/codex-async-question'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
// jsdom has no ResizeObserver; the answer fields grow with their text through one.
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
import { AskUserQuestionForm, type AskUserQuestionFormProps } from './AskUserQuestionForm'

const request: AskUserQuestionRequest = {
  requestId: 'q-1',
  previewFormat: 'markdown',
  questions: [{
    question: 'Which layout?', header: 'Layout', multiSelect: false,
    options: [{ label: 'Compact', description: '', preview: 'compact preview' }, { label: 'Comfortable', description: '', preview: 'comfortable preview' }],
  }],
}

let root: Root | undefined, container: HTMLDivElement | undefined
afterEach(async () => { await act(async () => root?.unmount()); container?.remove() })

async function mount(props: Partial<AskUserQuestionFormProps> = {}) {
  const onSubmit = vi.fn()
  const onDismiss = vi.fn()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  await act(async () => root!.render(createElement(AskUserQuestionForm, {
    request, onSubmit, onDismiss, renderPreview: ({ content }) => createElement('p', { 'data-preview': '' }, content), ...props,
  })))
  const button = (name: string) => [...container!.querySelectorAll('button')].find((b) => b.textContent?.includes(name))!
  return { onSubmit, onDismiss, button }
}

// The note and Other fields are growing textareas, not inputs.
const fields = () => [...container!.querySelectorAll('textarea')]
const type = (field: HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
})

it('touch: no shortcut hints, a Dismiss button, and keys do nothing', async () => {
  const { onDismiss, button } = await mount()
  expect(container!.textContent).not.toContain('chat.askUser.hintDismiss')
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  expect(onDismiss).not.toHaveBeenCalled()
  await act(async () => button('chat.askUser.dismiss').click())
  expect(onDismiss).toHaveBeenCalledOnce()
})

it('preselects the first previewed option and submits its note', async () => {
  const { onSubmit, button } = await mount()
  expect(container!.querySelector('[data-preview]')?.textContent).toBe('compact preview')
  await type(fields()[0]!, 'denser')
  await act(async () => button('chat.askUser.submit').click())
  expect(onSubmit).toHaveBeenCalledWith({ 'Which layout?': 'Compact' }, { 'Which layout?': { notes: 'denser' } })
})

it('touch: the Other field comes last; typing an answer drops the pick, its preview and note', async () => {
  const { onSubmit, button } = await mount()
  expect(fields().map((i) => i.placeholder)).toEqual(['chat.askUser.noteOptionalPlaceholder', 'chat.askUser.otherOption'])
  await type(fields().at(-1)!, ' neither ')
  expect(container!.querySelector('[data-preview]')).toBeNull()
  expect(fields().map((i) => i.placeholder)).toEqual(['chat.askUser.otherOption'])
  await act(async () => button('chat.askUser.submit').click())
  expect(onSubmit).toHaveBeenCalledWith({ 'Which layout?': 'neither' }, undefined)
})

it('keyboard: shortcuts only while the host says keys are in scope', async () => {
  let inScope = false
  const { onSubmit } = await mount({ keyboard: { inScope: () => inScope, mac: false } })
  expect(container!.textContent).toContain('chat.askUser.hintDismiss')
  expect(container!.textContent).not.toContain('chat.askUser.dismiss')
  const press = (key: string) => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key })) })
  await press('2')
  await press('Enter')
  expect(onSubmit).not.toHaveBeenCalled()
  inScope = true
  await press('2')
  await press('Enter')
  expect(onSubmit).toHaveBeenCalledWith({ 'Which layout?': 'Comfortable' }, undefined)
})

it('a blank Other answer does not count as one', async () => {
  const { button } = await mount()
  await type(fields().at(-1)!, '   ')
  expect(button('chat.askUser.submit').disabled).toBe(true)
})

it('answers once: after Submit neither Submit nor Dismiss responds again', async () => {
  const { onSubmit, onDismiss, button } = await mount()
  await act(async () => {
    button('chat.askUser.submit').click()
    button('chat.askUser.submit').click()
    button('chat.askUser.dismiss').click()
  })
  expect(onSubmit).toHaveBeenCalledOnce()
  expect(onDismiss).not.toHaveBeenCalled()
  // A picked option is submitted; only typed text reads as sent.
  expect(button('chat.submitting').disabled).toBe(true)
})

it('retains the input and permits retry when an asynchronous response fails', async () => {
  const onSubmit = vi.fn().mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValueOnce(undefined)
  const { button } = await mount({ onSubmit })
  await type(fields().at(-1)!, 'Keep this answer')
  await act(async () => button('chat.askUser.submit').click())
  expect(container!.querySelector('[role="alert"]')?.textContent).toBe('Connection lost')
  expect(fields()[0]!.value).toBe('Keep this answer')
  expect(button('chat.askUser.submit').disabled).toBe(false)
  await act(async () => button('chat.askUser.submit').click())
  expect(onSubmit).toHaveBeenCalledTimes(2)
  // The typed answer in flight reads as sent until the host clears the question.
  expect(button('chat.sending').disabled).toBe(true)
  expect(button('chat.sending').getAttribute('aria-busy')).toBe('true')
})

it('keeps repeated question text independent when requests provide stable answer keys', async () => {
  const { onSubmit, button } = await mount({ request: { requestId: 'repeated', questions: ['0', '1'].map(id => ({
    id, question: 'Environment?', header: 'Environment', multiSelect: false,
    options: [{ label: 'Staging', description: '' }, { label: 'Production', description: '' }],
  })) } })
  await act(async () => button('Staging').click())
  await act(async () => container!.querySelectorAll('button')[1]!.click())
  await act(async () => button('Production').click())
  await act(async () => button('chat.askUser.submit').click())
  expect(onSubmit).toHaveBeenCalledWith({ '0': 'Staging', '1': 'Production' }, undefined)
})

it('keyboard: leaves a key something else already took', async () => {
  const { onSubmit } = await mount({ keyboard: { inScope: () => true, mac: false } })
  const take = (e: KeyboardEvent) => { if (e.key === '2') e.preventDefault() }
  window.addEventListener('keydown', take, true)
  try {
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', cancelable: true })) })
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })) })
  } finally {
    window.removeEventListener('keydown', take, true)
  }
  expect(onSubmit).toHaveBeenCalledWith({ 'Which layout?': 'Compact' }, undefined)
})

it('touch: numbers the tabs and keeps the whole question outside the scrolling options', async () => {
  const second = { question: 'Which platforms should be checked before the release goes out?', header: 'Platforms', multiSelect: true, options: [{ label: 'iOS', description: '' }] }
  const { button } = await mount({ request: { ...request, questions: [request.questions[0]!, second] } })
  expect(button('Q1')).toBeDefined()
  expect(container!.textContent).not.toContain('LayoutPlatforms')
  await act(async () => button('Q2').click())
  const question = [...container!.querySelectorAll('p')].find((p) => p.textContent === second.question)!
  expect(question.closest('.overflow-y-auto')).toBeNull()
  expect(question.previousElementSibling?.textContent).toBe('Platforms')
})

it.each([false, true])('numbers long Codex question tabs and preserves answers (keyboard: %s)', async (keyboard) => {
  const titles = [
    'Which environments should receive the release after all verification steps have completed?',
    '发布前是否需要同时检查桌面端、手机端以及远程节点上的完整用户流程？',
    'Which checks should block the release when a supported platform cannot be verified?',
  ]
  const request = codexAsyncQuestionRequest({ id: 'long-questions', type: 'agent_message', text: '', questions: titles.map(title => ({ title, options: ['Yes', 'No'] })) })
  const { onSubmit, button } = await mount({ request, keyboard: keyboard ? { inScope: () => true, mac: false } : undefined })
  for (let i = 0; i < titles.length; i++) {
    const tab = button(`Q${i + 1}`)
    expect(tab?.textContent).toBe(`Q${i + 1}`)
    expect(tab.title).toBe(titles[i])
    expect(tab.getAttribute('aria-label')).toBe(`Q${i + 1}: ${titles[i]}`)
  }
  await act(async () => button('Q3').click())
  expect(container!.textContent).toContain(titles[2])
  expect(button('Q3').getAttribute('aria-pressed')).toBe('true')
  await act(async () => button('No').click())
  expect(button('Q3').textContent).toBe('Q3✓')
  await act(async () => button('Q1').click())
  await act(async () => button('Yes').click())
  await act(async () => {
    if (keyboard) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    else button('Q2').click()
  })
  expect(button('Q2').getAttribute('aria-pressed')).toBe('true')
  expect(container!.textContent).toContain(titles[1])
  await act(async () => button('Yes').click())
  await act(async () => button('chat.askUser.submit').click())
  expect(onSubmit).toHaveBeenCalledWith({ '0': 'Yes', '1': 'Yes', '2': 'No' }, undefined)
})

it('shows descriptions for all selected options in multiSelect mode', async () => {
  const multiRequest: AskUserQuestionRequest = {
    requestId: 'multi-desc',
    questions: [{
      question: 'Which checks should run?',
      header: 'Checks',
      multiSelect: true,
      options: [
        { label: 'Unit', description: 'Fast isolated tests' },
        { label: 'Lint', description: 'Static code rules' },
        { label: 'E2E', description: 'Full browser flow' },
      ],
    }],
  }
  const { button } = await mount({ request: multiRequest, keyboard: { inScope: () => true, mac: false } })
  await act(async () => button('Unit').click())
  expect(container!.textContent).toContain('Fast isolated tests')
  await act(async () => button('E2E').click())
  expect(container!.textContent).toContain('Unit:Fast isolated tests')
  expect(container!.textContent).toContain('E2E:Full browser flow')
  expect(container!.textContent).not.toContain('Static code rules')
})
