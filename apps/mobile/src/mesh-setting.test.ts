import { describe, expect, it } from 'vitest'
import { experimentalMeshFromStored, experimentalMeshStoredValue } from './mesh-setting'

describe('experimental mesh setting', () => {
  it('defaults off when the phone has no stored value', () => {
    expect(experimentalMeshFromStored(null)).toBe(false)
    expect(experimentalMeshFromStored(undefined)).toBe(false)
    expect(experimentalMeshFromStored('')).toBe(false)
    expect(experimentalMeshFromStored('0')).toBe(false)
    expect(experimentalMeshFromStored(experimentalMeshStoredValue(false))).toBe(false)
  })

  it('turns on only for the stored on value', () => {
    expect(experimentalMeshFromStored(experimentalMeshStoredValue(true))).toBe(true)
  })
})
