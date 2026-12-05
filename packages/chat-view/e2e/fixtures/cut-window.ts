import type { Page } from '@playwright/test'
import type { cutWindow } from '../../src/fixtures/cut-window'
import type { TestHost } from './test-host'

/**
 * Open the chat view on a window's tail. Each `loadEarlier` answers with the
 * next page, or waits for `window.finishEarlier()` when `hold` is set.
 */
export async function openCutWindow(page: Page, window: ReturnType<typeof cutWindow>, hold = false) {
  await page.context().setOffline(true)
  await page.addInitScript(({ pages, hold }) => {
    const host = globalThis as unknown as TestHost
    host.calls = []
    host.ReactNativeWebView = { postMessage(raw: string) {
      const request = JSON.parse(raw)
      if (request.type !== 'requestNative') return
      host.calls.push(request.action)
      const reply = (result: unknown) => queueMicrotask(() => host.__applyHost({ type: 'nativeActionResult', requestId: request.requestId, result }))
      if (request.action !== 'loadEarlier') { reply({}); return }
      const next = pages.shift() ?? { messages: [], replace: false, hasMoreHistory: false, hasNewerHistory: false }
      if (hold) host.finishEarlier = () => reply(next)
      else reply(next)
    } }
  }, { pages: window.pages, hold })
  await page.goto(new URL('../../dist/index.html', import.meta.url).href)
  await page.locator('html[data-chat-view-ready="true"]').waitFor({ state: 'attached' })
  await page.evaluate(() => (globalThis as unknown as TestHost).__applyHost({ type: 'channelToken', token: 'playwright-cut-window' }))
  await page.evaluate((tail) => (globalThis as unknown as TestHost).__applyHost({
    type: 'hydrate', transcriptWindow: true, hasMoreHistory: true, sessionStatus: 'streaming', messages: tail,
  }), window.tail)
}
