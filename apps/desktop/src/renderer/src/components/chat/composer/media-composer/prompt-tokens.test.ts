import { describe, expect, it } from 'vitest'
import { applyPromptItems, promptToken, promptTokenIds, reconcilePromptTokens, resolvePromptTokens, splitPrompt } from './prompt-tokens'

const a = promptToken('a')
const b = promptToken('b')

describe('prompt tokens', () => {
  it('splits text and tokens in order', () => {
    expect(splitPrompt(`make ${a} red and ${b}`)).toEqual([{ text: 'make ' }, { token: 'a' }, { text: ' red and ' }, { token: 'b' }])
    expect(promptTokenIds(`${a}${b}${a}`)).toEqual(['a', 'b', 'a'])
  })

  it('appends new tokens and drops gone ones with their trailing space', () => {
    expect(reconcilePromptTokens('', ['a'])).toBe(`${a} `)
    expect(reconcilePromptTokens('make', ['a'])).toBe(`make ${a} `)
    expect(reconcilePromptTokens(`${a} make ${b} red`, ['b'])).toBe(`make ${b} red`)
    expect(reconcilePromptTokens(`make ${a} red`, ['a'])).toBe(`make ${a} red`)
  })

  it('resolves tokens for the request and treats a prompt of chips alone as empty', () => {
    const name = (id: string) => `image ${id}`
    expect(resolvePromptTokens(`make ${a} red `, name)).toBe('make image a red')
    expect(resolvePromptTokens(`${a} ${b} `, name)).toBe('')
  })
})

describe('prompt edits and the items they mention', () => {
  const items = [{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: 'c', n: 3 }]
  const prompt = `${a} ${b} ${promptToken('c')} night`

  it('drops items whose chips were deleted and brings them back in their old order', () => {
    const removed = new Map()
    const cleared = applyPromptItems(items, prompt, `${promptToken('c')} night`, removed)
    expect(cleared).toEqual([items[2]])
    expect(applyPromptItems(cleared, `${promptToken('c')} night`, prompt, removed)).toEqual(items)
    expect(removed.size).toBe(0)
  })

  it('returns the same list for typing, and for a chip of an item it never removed', () => {
    expect(applyPromptItems(items, prompt, `${prompt}!`, new Map())).toBe(items)
    expect(applyPromptItems(items, '', promptToken('gone'), new Map())).toBe(items)
  })
})
