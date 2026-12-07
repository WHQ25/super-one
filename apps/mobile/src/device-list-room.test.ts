import { describe, expect, it } from 'vitest'
import { DEVICE_CHROME_PX, deviceListMaxHeights, EMPTY_DEVICE_LIST_LAYOUT, type DeviceListLayout } from './device-list-room'

const layout = (patch: Partial<DeviceListLayout>): DeviceListLayout => ({ ...EMPTY_DEVICE_LIST_LAYOUT, ...patch })

describe('deviceListMaxHeights', () => {
  it('keeps the cap until the drawer is laid out', () => {
    const maxes = deviceListMaxHeights(layout({ contentHeights: { a: 900 } }), ['a'], ['a'])
    expect(maxes.get('a')).toBe(256)
  })

  it('gives the only device the room under its heading', () => {
    const maxes = deviceListMaxHeights(layout({ paneHeight: 600, contentHeights: { a: 900 } }), ['a'], ['a'])
    expect(maxes.get('a')).toBe(600 - DEVICE_CHROME_PX)
  })

  it('hands a long device the room a short one leaves', () => {
    const maxes = deviceListMaxHeights(
      layout({ paneHeight: 600, contentHeights: { a: 80, b: 900 } }),
      ['a', 'b'],
      ['a', 'b'],
    )
    expect(maxes.get('b')).toBe(600 - DEVICE_CHROME_PX * 2 - 80)
    expect(maxes.get('a')).toBeGreaterThanOrEqual(80)
  })

  it('takes the rows above, the offline group and the bottom inset out of the room', () => {
    const maxes = deviceListMaxHeights(
      layout({ paneHeight: 900, listTop: 120, offlineHeight: 50, contentHeights: { a: 900, b: 900 } }),
      ['a', 'b'],
      ['a', 'b'],
      16,
    )
    const share = (900 - 120 - 50 - 16 - DEVICE_CHROME_PX * 2) / 2
    expect(maxes.get('a')).toBe(share)
    expect(maxes.get('b')).toBe(share)
  })

  it('charges a collapsed device its heading only', () => {
    const maxes = deviceListMaxHeights(
      layout({ paneHeight: 600, contentHeights: { a: 900, b: 900 } }),
      ['a', 'b'],
      ['a'],
    )
    expect([...maxes.keys()]).toEqual(['a'])
    expect(maxes.get('a')).toBe(600 - DEVICE_CHROME_PX * 2)
  })

  it('never drops an overflowing device under the cap', () => {
    const maxes = deviceListMaxHeights(
      layout({ paneHeight: 300, listTop: 200, contentHeights: { a: 900, b: 900 } }),
      ['a', 'b'],
      ['a', 'b'],
    )
    expect(maxes.get('a')).toBe(256)
    expect(maxes.get('b')).toBe(256)
  })

  it('counts a device that is not measured yet at the cap', () => {
    const maxes = deviceListMaxHeights(layout({ paneHeight: 800, contentHeights: { a: 900 } }), ['a', 'b'], ['a', 'b'])
    expect(maxes.get('a')).toBe(800 - DEVICE_CHROME_PX * 2 - 256)
  })
})
