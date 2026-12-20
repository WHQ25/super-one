import { describe, expect, it } from 'vitest'
import {
  COMPOSER_MODE_SPARKLE_COLORS, composerMode, composerModeRing, promptKeywordLetterColors, promptKeywordLetterLit, ULTRATHINK_COLORS,
} from './composer-mode'

const CLAUDE = ['ultrathink', 'ultracode'] as const
const mode = (text: string, ultracode = false, extra?: Pick<Parameters<typeof composerMode>[0], 'reminderArmed' | 'reminderTurn'>) =>
  composerMode({ text, promptKeywords: CLAUDE, ultracode, ...extra })

describe('composerMode', () => {
  it('shows ultrathink for a draft that asks for it', () => {
    expect(mode('fix the race, ultrathink')).toBe('ultrathink')
  })

  it('lets Ultracode outrank ultrathink when armed, running, or requested in the draft, and stays off when idle without arming', () => {
    expect(mode('', true)).toBeNull()
    expect(mode('ultrathink about it', true)).toBe('ultrathink')
    expect(mode('ultrathink about it', true, { reminderArmed: 'ultracode' })).toBe('ultracode')
    expect(mode('ultrathink about it', false, { reminderArmed: 'ultracode' })).toBe('ultrathink')
    expect(mode('', false, { reminderArmed: 'ultracode' })).toBeNull()
    expect(mode('ultrathink about it', false, { reminderTurn: 'ultracode' })).toBe('ultracode')
    expect(mode('ultrathink, then ultracode')).toBe('ultracode')
  })

  it('follows the keyword rules: a question about ultracode does not ask for it', () => {
    expect(mode('what is ultracode?')).toBeNull()
  })

  it('shows nothing for a harness that reads no keywords', () => {
    expect(composerMode({ text: 'ultrathink ultracode', promptKeywords: [], ultracode: true, reminderArmed: 'ultracode' })).toBeNull()
  })

  it('shows Codex Ultra and Persistent when armed or running, and clears once idle without arming', () => {
    const draft = { text: '', promptKeywords: [], ultracode: false }
    expect(composerMode({ ...draft, codexReasoningEffort: 'persistent' })).toBeNull()
    expect(composerMode({ ...draft, codexReasoningEffort: 'ultra' })).toBeNull()
    expect(composerMode({ ...draft, codexReasoningEffort: 'persistent', reminderArmed: 'codex-persistent' })).toBe('codex-persistent')
    expect(composerMode({ ...draft, codexReasoningEffort: 'ultra', reminderArmed: 'codex-ultra' })).toBe('codex-ultra')
    expect(composerMode({ ...draft, codexReasoningEffort: 'high', reminderArmed: 'codex-ultra' })).toBeNull()
    expect(composerMode({ ...draft, codexReasoningEffort: 'high', reminderTurn: 'codex-persistent' })).toBe('codex-persistent')
    expect(composerMode({ ...draft, codexReasoningEffort: 'high', reminderTurn: 'codex-ultra' })).toBe('codex-ultra')
    expect(composerMode({ text: 'ultrathink', promptKeywords: [], ultracode: false, codexReasoningEffort: 'ultra', reminderArmed: 'codex-ultra' })).toBe('codex-ultra')
    expect(composerMode({ text: '', promptKeywords: [], ultracode: false, codexReasoningEffort: 'xhigh' })).toBeNull()
  })
})

describe('composer mode palettes', () => {
  it('closes every ring on its first colour, so the turn has no seam', () => {
    for (const ring of [composerModeRing('ultracode', false), composerModeRing('codex-ultra', true), composerModeRing('codex-persistent', true), composerModeRing('ultrathink', true)]) {
      expect(ring.at(-1)).toEqual(ring[0])
    }
    expect(composerModeRing('ultrathink', false)).toHaveLength(ULTRATHINK_COLORS.length + 1)
  })

  it('gives each sparkled composer mode its own palette', () => {
    expect(Object.keys(COMPOSER_MODE_SPARKLE_COLORS).sort()).toEqual(['codex-persistent', 'codex-ultra', 'ultracode'])
  })
})

describe('prompt keyword letters', () => {
  it('runs ultrathink\'s rainbow by letter, wrapping after violet, and keeps Ultracode purple', () => {
    expect(promptKeywordLetterColors('ultrathink', 7, false).color).toEqual(ULTRATHINK_COLORS[0])
    expect(promptKeywordLetterColors('ultracode', 4, true)).toEqual({ color: [175, 135, 255], shimmer: [208, 180, 255] })
  })

  it('lights a three-letter band that steps one letter at a time over a 30-step cycle', () => {
    const lit = (step: number) => Array.from({ length: 10 }, (_, i) => i).filter((i) => promptKeywordLetterLit(step, i))
    expect(lit(0)).toEqual([0])
    expect(lit(4)).toEqual([2, 3, 4])
    expect(lit(12)).toEqual([])
    expect(lit(30)).toEqual(lit(0))
  })
})
