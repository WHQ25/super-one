import { scrollToEdge } from './fixtures/scroll-to-edge'
import { expect, test, type Page } from '@playwright/test'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DEFAULT_WINDOW_BUDGET, selectTranscriptWindow } from '@superone/shared/transcript-window/select-window'
import { applyWindowResult, EMPTY_WINDOW_LOOKUP, materializeWindowMessage } from '@superone/shared/transcript-window/window-store'
import { textMessage, windowSource } from '@superone/shared/transcript-window/window-fixtures'

const url = pathToFileURL(resolve(import.meta.dirname, '../dist/index.html')).href
const budget = { ...DEFAULT_WINDOW_BUDGET, maxBytes: 48 * 1024, targetChars: 2500 }

const replies = {
  prose: () => Array.from({ length: 400 }, (_, i) => `Paragraph ${i}: ${'the reply keeps explaining. '.repeat(8)}`).join('\n\n'),
  fence: () => `Module:\n\n\`\`\`ts\n${Array.from({ length: 900 }, (_, i) => `export const value${i} = ${i}`).join('\n')}\n\`\`\``,
  table: () => `| Case | Result |\n| --- | --- |\n${Array.from({ length: 900 }, (_, i) => `| case ${i} | pass |`).join('\n')}`,
}

/** A partial reply as native would hold it, and the page its earlier part arrives as. */
function fixture(kind: keyof typeof replies, status: 'idle' | 'streaming') {
  const transcript = [textMessage('ask', 'user', 'Explain everything'),
    textMessage('reply', 'assistant', replies[kind](), status === 'streaming' ? 'streaming' : 'complete')]
  const source = windowSource(transcript)
  const tail = applyWindowResult(null, { ...selectTranscriptWindow(source, {}, budget), total: 2 }, EMPTY_WINDOW_LOOKUP).state
  const grown = applyWindowResult(tail, { ...selectTranscriptWindow(source, { anchor: tail.older!, direction: 'before' }, budget), total: 2 }, EMPTY_WINDOW_LOOKUP, 'older').state
  return {
    tail: tail.messages.map(materializeWindowMessage),
    page: { messages: grown.messages.map(materializeWindowMessage), messageOrder: grown.messages.map((m) => m.id), replace: false,
      hasMoreHistory: grown.older !== null, hasNewerHistory: false },
    full: transcript[1],
  }
}

async function open(page: Page, kind: keyof typeof replies = 'prose', holdEarlier = false, sessionStatus: 'idle' | 'streaming' = 'idle') {
  const data = fixture(kind, sessionStatus)
  await page.context().setOffline(true)
  await page.addInitScript(({ data, holdEarlier }) => {
    const host = window as any
    host.calls = []
    host.copied = []
    host.ReactNativeWebView = { postMessage(raw: string) {
      const request = JSON.parse(raw)
      if (request.type !== 'requestNative') return
      host.calls.push(request.action)
      const reply = (result: unknown) => queueMicrotask(() => host.__applyHost({ type: 'nativeActionResult', requestId: request.requestId, result }))
      if (request.action === 'loadEarlier') {
        if (holdEarlier) host.finishEarlier = () => reply(data.page)
        else reply(data.page)
      }
      else if (request.action === 'loadFullMessage') reply({ message: data.full })
      else if (request.action === 'copyText') { host.copied.push(request.payload.text); reply({}) }
      else reply({})
    } }
  }, { data, holdEarlier })
  await page.goto(url)
  await expect(page.locator('html')).toHaveAttribute('data-chat-view-ready', 'true')
  await page.evaluate(() => (window as any).__applyHost({ type: 'channelToken', token: 'playwright-window' }))
  await page.evaluate(({ tail, sessionStatus }) => (window as any).__applyHost({ type: 'hydrate', transcriptWindow: true, hasMoreHistory: true, sessionStatus, messages: tail }),
    { tail: data.tail, sessionStatus })
  return data
}

test('shows the tail of a partial reply without an earlier-part notice', async ({ page }) => {
  await open(page)
  await expect(page.getByTestId('window-earlier-part')).toHaveCount(0)
  await expect(page.getByTestId('edge-loader-top')).toHaveCount(0)
  await expect(page.getByText('Earlier part of this message', { exact: false })).toHaveCount(0)
  await expect(page.locator('[data-turn-id="reply"]')).toContainText('Paragraph 399')
  await expect(page.locator('[data-turn-id="reply"]')).not.toContainText('Paragraph 0:')
  await page.screenshot({ path: test.info().outputPath('partial-reply.png') })
})

for (const sessionStatus of ['idle', 'streaming'] as const) {
  test(`loads the earlier part into the same message without moving what is on screen (${sessionStatus})`, async ({ page }) => {
    const data = await open(page, 'prose', true, sessionStatus)
    const reply = data.page.messages.find((message) => message.id === 'reply')!.content[0] as { text: string }
    const earliest = reply.text.match(/Paragraph \d+:/)![0]
    const marker = page.locator('[data-turn-id="reply"] p', { hasText: 'Paragraph 399' })
    await scrollToEdge(page)
    await expect.poll(() => page.evaluate(() => (window as any).calls.includes('loadEarlier'))).toBe(true)
    await expect(page.getByTestId('edge-loader-top')).toHaveText('Loading...')
    const before = await marker.evaluate((element) => element.getBoundingClientRect().top)
    await page.evaluate(() => (window as any).finishEarlier())
    await expect(page.getByTestId('edge-loader-top')).toHaveCount(0)
    await expect(page.locator('[data-turn-id="reply"]')).toHaveCount(1)
    // Measure once the earlier part is on screen, so a deferred streaming commit cannot hide a jump.
    await expect(page.locator('[data-turn-id="reply"]')).toContainText(earliest)
    const after = await marker.evaluate((element) => element.getBoundingClientRect().top)
    expect(Math.abs(after - before)).toBeLessThan(4)
  })
}

test('copies the whole reply, not the part on screen', async ({ page }) => {
  const data = await open(page)
  await page.locator('[data-turn-id="reply"]').scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: 'Copy' }).last().click()
  await expect.poll(() => page.evaluate(() => (window as any).copied.length)).toBe(1)
  const copied = await page.evaluate(() => (window as any).copied[0] as string)
  expect(copied).toBe((data.full.content[0] as { text: string }).text.trim())
})

test('renders a slice that starts inside a code fence as code', async ({ page }) => {
  await open(page, 'fence')
  const reply = page.locator('[data-turn-id="reply"]')
  await expect(reply.locator('pre')).toHaveCount(1)
  await expect(reply.locator('pre')).toContainText('export const value899 = 899')
  await expect(reply).not.toContainText('```')
})

test('repeats the header rows of a table a slice starts inside', async ({ page }) => {
  await open(page, 'table')
  const table = page.locator('[data-turn-id="reply"] table').first()
  await expect(table.locator('th').first()).toHaveText('Case')
  await expect(table).toContainText('case 899')
})
