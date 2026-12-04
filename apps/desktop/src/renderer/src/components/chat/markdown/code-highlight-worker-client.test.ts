import type { CodeHighlighterPlugin } from '@streamdown/code'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CODE_THEMES, type CodeHighlightRequest, type CodeHighlightResponse, type CodeHighlightResult } from './code-highlight-protocol'

const tokens = (content: string): CodeHighlightResult => ({ fg: '#fff', tokens: [[{ content, offset: 0 }]] })

class FakeWorker {
  static instances: FakeWorker[] = []
  onmessage: ((event: MessageEvent<CodeHighlightResponse>) => void) | null = null
  onerror: (() => void) | null = null
  posted: CodeHighlightRequest[] = []
  terminated = false
  constructor() { FakeWorker.instances.push(this) }
  postMessage(request: CodeHighlightRequest) { this.posted.push(request) }
  terminate() { this.terminated = true }
  reply(response: CodeHighlightResponse) { this.onmessage?.({ data: response } as MessageEvent<CodeHighlightResponse>) }
}

function basePlugin() {
  const highlight = vi.fn<CodeHighlighterPlugin['highlight']>((options) => tokens(`main:${options.code}`))
  const plugin = { name: 'shiki', type: 'code-highlighter', highlight, getThemes: () => CODE_THEMES.dark, supportsLanguage: () => true, getSupportedLanguages: () => [] } as unknown as CodeHighlighterPlugin
  return { plugin, highlight }
}

const options = (code: string) => ({ code, language: 'ts' as const, themes: CODE_THEMES.dark })

async function load() {
  const { offThreadCodePlugin } = await import('./code-highlight-worker-client')
  return offThreadCodePlugin
}

beforeEach(() => { vi.resetModules(); FakeWorker.instances = [] })
afterEach(() => { vi.unstubAllGlobals() })

describe('offThreadCodePlugin', () => {
  it('runs the plugin on this thread where workers are missing', async () => {
    vi.stubGlobal('Worker', undefined)
    const { plugin, highlight } = basePlugin()
    const offThread = (await load())(plugin, 'dark')
    expect(offThread.highlight(options('a'))).toEqual(tokens('main:a'))
    expect(highlight).toHaveBeenCalledTimes(1)
  })

  it('tokenizes in the worker once per code and answers repeats from memory', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    const { plugin, highlight } = basePlugin()
    const offThread = (await load())(plugin, 'dark')
    const first = vi.fn()
    const second = vi.fn()
    expect(offThread.highlight(options('a'), first)).toBeNull()
    expect(offThread.highlight(options('a'), second)).toBeNull()
    const worker = FakeWorker.instances[0]
    expect(FakeWorker.instances).toHaveLength(1)
    expect(worker.posted).toEqual([{ id: 1, theme: 'dark', code: 'a', language: 'ts' }])

    worker.reply({ id: 1, ok: true, result: tokens('worker:a') })
    expect(first).toHaveBeenCalledWith(tokens('worker:a'))
    expect(second).toHaveBeenCalledWith(tokens('worker:a'))
    // A block that mounts again gets its tokens in the same pass.
    expect(offThread.highlight(options('a'), first)).toEqual(tokens('worker:a'))
    expect(worker.posted).toHaveLength(1)
    expect(first).toHaveBeenCalledTimes(1)
    expect(highlight).not.toHaveBeenCalled()
  })

  it('keeps light and dark results apart', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    const offThreadCodePlugin = await load()
    const dark = offThreadCodePlugin(basePlugin().plugin, 'dark')
    const light = offThreadCodePlugin(basePlugin().plugin, 'light')
    dark.highlight(options('a'))
    FakeWorker.instances[0].reply({ id: 1, ok: true, result: tokens('dark') })
    expect(light.highlight(options('a'))).toBeNull()
    expect(FakeWorker.instances[0].posted.map(request => request.theme)).toEqual(['dark', 'light'])
  })

  it('highlights on this thread when the worker refuses a request or fails', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    const { plugin, highlight } = basePlugin()
    const offThread = (await load())(plugin, 'dark')
    const refused = vi.fn()
    const lost = vi.fn()
    offThread.highlight(options('a'), refused)
    offThread.highlight(options('b'), lost)
    const worker = FakeWorker.instances[0]

    worker.reply({ id: 1, ok: false })
    expect(refused).toHaveBeenCalledWith(tokens('main:a'))

    worker.onerror?.()
    expect(worker.terminated).toBe(true)
    expect(lost).toHaveBeenCalledWith(tokens('main:b'))
    // Later code no longer waits on a worker.
    expect(offThread.highlight(options('c'))).toEqual(tokens('main:c'))
    expect(FakeWorker.instances).toHaveLength(1)
    expect(highlight).toHaveBeenCalledTimes(3)
  })
})
