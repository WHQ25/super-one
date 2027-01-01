/** @vitest-environment jsdom */

import { describe, expect, it } from 'vitest'
import {
  BOT_COMPOSER_COLLAPSE_WIDTH_BUFFER,
  computeSingleLineWidth,
  hasBotComposerTopContent,
  resolveBotEditorMultiline,
} from './bot-composer-layout'

describe('computeSingleLineWidth', () => {
  it('subtracts leading, trailing and gaps between present flex items', () => {
    expect(computeSingleLineWidth({
      containerWidth: 400,
      leadingWidth: 28,
      trailingWidth: 60,
      columnGap: 6,
    })).toBe(300)
  })

  it('counts only one gap when trailing controls are absent', () => {
    expect(computeSingleLineWidth({
      containerWidth: 400,
      leadingWidth: 28,
      trailingWidth: 0,
      columnGap: 6,
    })).toBe(366)
  })

  it('returns null when container has no width', () => {
    expect(computeSingleLineWidth({
      containerWidth: 0,
      leadingWidth: 28,
      trailingWidth: 60,
      columnGap: 6,
    })).toBeNull()
  })
})

describe('resolveBotEditorMultiline', () => {
  it('collapses to single line when text is empty', () => {
    expect(resolveBotEditorMultiline({
      prev: true,
      text: '',
      hasMultipleBlocks: false,
      contentHeight: 24,
      lineHeight: 24,
      inlineContentWidth: 0,
      singleLineWidth: 300,
    })).toBe(false)
  })

  it('expands on newline or multiple blocks', () => {
    expect(resolveBotEditorMultiline({
      prev: false,
      text: 'a\nb',
      hasMultipleBlocks: false,
      contentHeight: 24,
      lineHeight: 24,
      inlineContentWidth: 20,
      singleLineWidth: 300,
    })).toBe(true)

    expect(resolveBotEditorMultiline({
      prev: false,
      text: 'ab',
      hasMultipleBlocks: true,
      contentHeight: 24,
      lineHeight: 24,
      inlineContentWidth: 20,
      singleLineWidth: 300,
    })).toBe(true)
  })

  it('expands when single-line editor wraps beyond threshold', () => {
    expect(resolveBotEditorMultiline({
      prev: false,
      text: 'a long line that wraps',
      hasMultipleBlocks: false,
      contentHeight: 48,
      lineHeight: 24,
      inlineContentWidth: 305,
      singleLineWidth: 300,
    })).toBe(true)
  })

  it('stays expanded when text fits on one line only at expanded width', () => {
    expect(resolveBotEditorMultiline({
      prev: true,
      text: 'a long line that wraps',
      hasMultipleBlocks: false,
      contentHeight: 24,
      lineHeight: 24,
      inlineContentWidth: 305,
      singleLineWidth: 300,
    })).toBe(true)
  })

  it('stays expanded within the hysteresis buffer of single-line width', () => {
    expect(resolveBotEditorMultiline({
      prev: true,
      text: 'almost fits',
      hasMultipleBlocks: false,
      contentHeight: 24,
      lineHeight: 24,
      inlineContentWidth: 300 - BOT_COMPOSER_COLLAPSE_WIDTH_BUFFER + 1,
      singleLineWidth: 300,
    })).toBe(true)
  })

  it('collapses when inline width fits inside single-line width minus buffer', () => {
    expect(resolveBotEditorMultiline({
      prev: true,
      text: 'short now',
      hasMultipleBlocks: false,
      contentHeight: 24,
      lineHeight: 24,
      inlineContentWidth: 300 - BOT_COMPOSER_COLLAPSE_WIDTH_BUFFER,
      singleLineWidth: 300,
    })).toBe(false)
  })

  it('stays expanded when width geometry is unavailable', () => {
    expect(resolveBotEditorMultiline({
      prev: true,
      text: 'short now',
      hasMultipleBlocks: false,
      contentHeight: 24,
      lineHeight: 24,
      inlineContentWidth: null,
      singleLineWidth: 300,
    })).toBe(true)

    expect(resolveBotEditorMultiline({
      prev: true,
      text: 'short now',
      hasMultipleBlocks: false,
      contentHeight: 24,
      lineHeight: 24,
      inlineContentWidth: 100,
      singleLineWidth: null,
    })).toBe(true)
  })
})

describe('hasBotComposerTopContent', () => {
  it('returns false for null or empty container', () => {
    expect(hasBotComposerTopContent(null)).toBe(false)
    const el = document.createElement('div')
    expect(hasBotComposerTopContent(el)).toBe(false)
    el.append('   ')
    expect(hasBotComposerTopContent(el)).toBe(false)
  })

  it('returns true when an element or text is inserted above the editor', () => {
    const el = document.createElement('div')
    const chip = document.createElement('div')
    el.appendChild(chip)
    expect(hasBotComposerTopContent(el)).toBe(true)

    const textEl = document.createElement('div')
    textEl.append('dock item')
    expect(hasBotComposerTopContent(textEl)).toBe(true)
  })
})
