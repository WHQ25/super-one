import { describe, expect, it } from 'vitest'
import type { ModElement } from '@superone/shared/mod-ui'
import { commandRowShowsName } from './command-row'

const label = (...children: Array<string | ModElement>): ModElement => ({ type: 'Text', children })

describe('commandRowShowsName', () => {
  it('drops the name when the label spells it, a leading slash aside', () => {
    expect(commandRowShowsName(label({ type: 'Text', props: { color: 'magenta' }, children: ['/compact'] }), 'compact')).toBe(false)
    expect(commandRowShowsName(label('compact'), 'compact')).toBe(false)
  })

  it('keeps the name after any other label, or one painted with a background or inverse', () => {
    expect(commandRowShowsName(label('/compact ★'), 'compact')).toBe(true)
    expect(commandRowShowsName(label({ type: 'Text', props: { backgroundColor: 'red' }, children: ['/compact'] }), 'compact')).toBe(true)
    expect(commandRowShowsName(label({ type: 'Text', props: { inverse: true }, children: ['compact'] }), 'compact')).toBe(true)
  })

  it('never repeats the name a label already holds as the engine node', () => {
    expect(commandRowShowsName(label('★ ', { type: 'engine', ref: 0 }), 'compact')).toBe(false)
  })
})
