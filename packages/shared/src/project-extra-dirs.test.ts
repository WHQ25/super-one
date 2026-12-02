import { describe, expect, it } from 'vitest'
import { parseProjectExtraDirs } from './project-extra-dirs'

describe('reading persisted project workspace folders', () => {
  it('returns the stored list for a well-formed column', () => {
    expect(parseProjectExtraDirs('["/a","/b"]')).toEqual(['/a', '/b'])
  })

  it('reads an empty list when the column is null, blank or not yet migrated', () => {
    expect(parseProjectExtraDirs(null)).toEqual([])
    expect(parseProjectExtraDirs(undefined)).toEqual([])
    expect(parseProjectExtraDirs('')).toEqual([])
  })

  it('degrades to an empty list instead of throwing when the column holds garbage', () => {
    expect(parseProjectExtraDirs('not json')).toEqual([])
    expect(parseProjectExtraDirs('{"not":"an array"}')).toEqual([])
  })

  it('drops non-string and blank entries a hand-edited database might contain', () => {
    expect(parseProjectExtraDirs('["/a", 42, null, "  ", "/b"]')).toEqual(['/a', '/b'])
  })
})
