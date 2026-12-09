import { describe, expect, it } from 'vitest'
import {
  IMAGE_GENERATOR_SUBAGENT_COLOR_CLASSES,
  SUBAGENT_COLOR_CLASSES,
  SUBAGENT_COLOR_POOL,
  getSubagentColorClasses,
} from './subagent-colors'

describe('getSubagentColorClasses', () => {
  it('gives the image generator its fixed colour whatever the pool drew', () => {
    expect(getSubagentColorClasses(undefined, true)).toBe(IMAGE_GENERATOR_SUBAGENT_COLOR_CLASSES)
    expect(getSubagentColorClasses(3, true)).toBe(IMAGE_GENERATOR_SUBAGENT_COLOR_CLASSES)
  })

  it('keeps the pool draw for every other card', () => {
    expect(getSubagentColorClasses(1)).toBe(SUBAGENT_COLOR_CLASSES.blue)
    expect(getSubagentColorClasses(undefined)).toBe(SUBAGENT_COLOR_CLASSES.purple)
  })

  it('keeps the fixed colour out of the pool', () => {
    const pooled = SUBAGENT_COLOR_POOL.map((name) => SUBAGENT_COLOR_CLASSES[name].text)
    expect(pooled).not.toContain(IMAGE_GENERATOR_SUBAGENT_COLOR_CLASSES.text)
  })
})
