import { expect, test } from '@playwright/test'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { compactProcessHistory } from '../src/fixtures/transcript-segmentation'
import type { ChatMessage, CodexThreadItem } from '@superone/shared/agent-types'
import { buildCompactBoundaryMessage } from '@superone/shared/compact-boundary'
import { longReplyText, textMessage } from '@superone/shared/transcript-window/window-fixtures'
import { cutWindow } from '../src/fixtures/cut-window'
import { openCutWindow } from './fixtures/cut-window'
import { scrollToEdge } from './fixtures/scroll-to-edge'
import type { TestHost } from './fixtures/test-host'

test.beforeEach(async ({ page }) => {
  await page.context().setOffline(true)
  await page.goto(pathToFileURL(resolve(import.meta.dirname, '../dist/index.html')).href)
  await expect(page.locator('html')).toHaveAttribute('data-chat-view-ready', 'true')
})

test('each side of a compaction folds its own process under its own Detail', async ({ page }) => {
  await page.evaluate(messages => (globalThis as unknown as TestHost).__applyHost({ type: 'hydrate', messages, sessionStatus: 'idle' }), compactProcessHistory())

  const detail = page.locator('.turn-detail-section button')
  await expect(detail).toHaveCount(2)
  await expect(detail.first()).toHaveAttribute('aria-expanded', 'false')
  await expect(detail.first()).toContainText('5')
  await expect(detail.last()).toContainText('1')
  await expect(page.getByText('Continuing the implementation.')).toBeVisible()
  await expect(page.getByText('The implementation is ready.')).toBeVisible()
  await expect(page.locator('[data-turn-id="process-compact"]')).toBeVisible()
  await expect(page.getByText('echo before-compact', { exact: true })).toHaveCount(0)
  await expect(page.getByText('echo after-compact', { exact: true })).toHaveCount(0)
  await expect(page.getByText(/Thought for/)).toHaveCount(0)

  await detail.last().click()
  await expect(page.getByText('echo after-compact', { exact: true })).toBeVisible()
  await expect(page.getByText(/Thought for/)).toBeVisible()
  await expect(page.getByText('echo before-compact', { exact: true })).toHaveCount(0)
  await detail.first().click()
  await expect(page.getByText('echo before-compact', { exact: true })).toBeVisible()
  const order = await page.locator('article[data-turn-id], [data-turn-id="process-compact"]').evaluateAll(elements => elements.map(el => el.getAttribute('data-turn-id')))
  expect(order).toEqual(['compact-process', 'process-compact', 'compact-process:after:process-compact'])
  await detail.first().click()
  await expect(page.getByText('echo before-compact', { exact: true })).toHaveCount(0)
  await expect(page.getByText('echo after-compact', { exact: true })).toBeVisible()
})

test('uses the whole-turn threshold when each side of the cut has few tools', async ({ page }) => {
  const [source, compact] = compactProcessHistory()
  source!.content = source!.content.filter(block => !('toolUseId' in block) || !['before-1', 'before-2', 'before-3'].includes(block.toolUseId))
  await page.evaluate(messages => (globalThis as unknown as TestHost).__applyHost({ type: 'hydrate', messages, sessionStatus: 'idle' }), [source, compact])
  const detail = page.locator('.turn-detail-section button')
  await expect(detail).toHaveCount(2)
  await expect(detail.first()).toContainText('2')
  await expect(detail.last()).toContainText('1')
  await expect(page.getByText('echo before-compact', { exact: true })).toHaveCount(0)
  await expect(page.getByText('echo after-compact', { exact: true })).toHaveCount(0)
  await detail.last().click()
  await expect(page.getByText('echo after-compact', { exact: true })).toBeVisible()
})

test('folds a live continuation when the turn completes', async ({ page }, info) => {
  const history = compactProcessHistory()
  const streaming: ChatMessage = { ...history[0]!, status: 'streaming' }
  await page.evaluate(messages => (globalThis as unknown as TestHost).__applyHost({ type: 'hydrate', messages, sessionStatus: 'streaming' }),
    [streaming, history[1]])
  await expect(page.getByText('echo after-compact', { exact: true })).toBeVisible()

  await page.evaluate(messages => (globalThis as unknown as TestHost).__applyHost({ type: 'applyReductionPatch', messages, sessionStatus: 'idle' }), history)
  await expect(page.locator('.turn-detail-section button')).toHaveCount(2)
  await expect(page.getByText('echo before-compact', { exact: true })).toHaveCount(0)
  await expect(page.getByText('echo after-compact', { exact: true })).toHaveCount(0)
  await expect(page.getByText(/Thought for/)).toHaveCount(0)
  await expect(page.getByText('The implementation is ready.')).toBeVisible()
  await page.evaluate(() => {
    (globalThis as unknown as TestHost).__applyHost({ type: 'setTheme', scheme: 'dark' })
    window.scrollTo(0, 0)
  })
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.screenshot({ path: info.outputPath('compact-process-collapsed.png') })
})

test('shows one disclosure when compaction precedes the first output', async ({ page }) => {
  const [complete] = compactProcessHistory()
  const empty: ChatMessage = { ...complete!, status: 'streaming', content: [] }
  const compact = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 120_000, postTokens: 20_000 },
    'empty-compact', empty.createdAt, empty, [empty])
  await page.evaluate(messages => (globalThis as unknown as TestHost).__applyHost({ type: 'hydrate', messages, sessionStatus: 'idle' }), [complete, compact])
  await expect(page.locator('.turn-detail-section button')).toHaveCount(1)
  await expect(page.locator('.turn-detail-section button')).toContainText('6')
  await expect(page.getByText('echo after-compact', { exact: true })).toHaveCount(0)
  await page.locator('.turn-detail-section button').click()
  await expect(page.getByText('echo after-compact', { exact: true })).toBeVisible()
})

test('keeps an unfinished tool tail visible across the cut', async ({ page }) => {
  const [source, compact] = compactProcessHistory()
  source!.status = 'interrupted'
  source!.content = source!.content.slice(0, -1)
  await page.evaluate(messages => (globalThis as unknown as TestHost).__applyHost({ type: 'hydrate', messages, sessionStatus: 'idle' }), [source, compact])
  await expect(page.locator('.turn-detail-section button')).toHaveCount(1)
  await expect(page.getByText('echo before-compact', { exact: true })).toBeVisible()
  await expect(page.getByText('echo after-compact', { exact: true })).toBeVisible()
})

test('each stretch of a legacy Codex turn split by multiple compactions has its own Detail', async ({ page }) => {
  const command = (id: string): CodexThreadItem => ({ id, type: 'command_execution', command: `echo ${id}`,
    aggregatedOutput: '', status: 'completed', exitCode: 0 })
  const source: ChatMessage = { id: 'legacy-process', role: 'assistant', providerId: 'codex', content: [],
    status: 'streaming', createdAt: '', metadata: { codex: { threadId: 'thread', usage: null, items: [
      { id: 'progress', type: 'agent_message', text: 'Continuing the implementation.' },
      { id: 'thinking-before', type: 'reasoning', text: 'Plan the work.' }, command('before-compact'),
    ] } } }
  const event = { type: 'compact_boundary' as const, trigger: 'auto' as const, preTokens: 120_000, postTokens: 20_000 }
  const first = buildCompactBoundaryMessage(event, 'legacy-first', '', source, [source])
  const middle: ChatMessage = { ...source, metadata: { codex: { ...source.metadata!.codex!, items: [
    ...source.metadata!.codex!.items, command('between-compacts'),
  ] } } }
  const second = buildCompactBoundaryMessage(event, 'legacy-second', '', middle, [first, middle])
  const complete: ChatMessage = { ...middle, status: 'complete', metadata: { codex: { ...middle.metadata!.codex!, items: [
    ...middle.metadata!.codex!.items, command('after-compacts'),
    { id: 'thinking-after', type: 'reasoning', text: 'Verify the change.' },
    { id: 'answer', type: 'agent_message', text: 'The implementation is ready.' },
  ] } } }
  await page.evaluate(messages => (globalThis as unknown as TestHost).__applyHost({ type: 'hydrate', messages, sessionStatus: 'idle' }), [complete, first, second])
  const detail = page.locator('.turn-detail-section button')
  const commands = ['before-compact', 'between-compacts', 'after-compacts']
  await expect(detail).toHaveCount(3)
  for (const id of commands) await expect(page.getByText(`echo ${id}`, { exact: true })).toHaveCount(0)
  await expect(page.getByText('The implementation is ready.')).toBeVisible()
  for (const [index, id] of commands.entries()) {
    await expect(detail.nth(index)).toContainText('1')
    await detail.nth(index).click()
    await expect(page.getByText(`echo ${id}`, { exact: true })).toBeVisible()
    for (const later of commands.slice(index + 1)) await expect(page.getByText(`echo ${later}`, { exact: true })).toHaveCount(0)
  }
  await detail.nth(1).click()
  await expect(page.getByText('echo between-compacts', { exact: true })).toHaveCount(0)
  await expect(page.getByText('echo after-compacts', { exact: true })).toBeVisible()
})

test('draws a marker whose cut is on screen when a streaming compacted turn opens partway', async ({ page }) => {
  const opened = textMessage('turn', 'assistant', longReplyText(40 * 1024), 'streaming')
  const boundary = buildCompactBoundaryMessage({ type: 'compact_boundary', trigger: 'auto', preTokens: 100 }, 'c1', '', opened)
  const turn: ChatMessage = { ...opened, content: [...opened.content, { type: 'text', text: 'After the compaction.' }] }
  const cut = cutWindow([textMessage('user', 'user', 'go'), boundary, turn], { maxBytes: 64 * 1024, maxFragments: 24, targetChars: 3000 })
  expect(cut.tail.map((row) => row.id)).toEqual(['c1', 'turn'])
  await openCutWindow(page, cut, true)
  // In place before any page arrives.
  const marker = page.locator('[data-turn-id="c1"]')
  await expect(marker).toBeVisible()
  await expect(page.getByText('After the compaction.')).toBeVisible()
  const order = () => page.locator('article[data-turn-id], [data-turn-id="c1"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-turn-id')))
  expect(await order()).toEqual(['turn', 'c1', 'turn:after:c1'])

  await scrollToEdge(page)
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as TestHost).calls.includes('loadEarlier'))).toBe(true)
  const top = () => marker.evaluate((element) => element.getBoundingClientRect().top)
  const shown = await top()
  const head = page.locator('article[data-turn-id="turn"]')
  const length = await head.evaluate((element) => element.textContent!.length)
  await page.evaluate(() => (globalThis as unknown as TestHost).finishEarlier())
  await expect.poll(() => head.evaluate((element) => element.textContent!.length)).toBeGreaterThan(length)
  await page.evaluate(() => new Promise(requestAnimationFrame))
  expect(Math.abs(await top() - shown)).toBeLessThan(4)
  expect(await order()).toEqual(['turn', 'c1', 'turn:after:c1'])
})
