import { SESSION_LIST_CAP_PX, shareListRoom } from '@superone/shared/list-room-share'

/** A device heading (38), the swipe row's 2pt gap, and the 4pt under its section. */
export const DEVICE_CHROME_PX = 44

/**
 * What the drawer has measured around its device lists. None of it moves when
 * a list's own height changes, so sizing the lists from it cannot feed back.
 */
export interface DeviceListLayout {
  /** The drawer's scroll viewport. Zero until it is laid out. */
  paneHeight: number
  /** Scroll content above the first device: top padding, bots, Pinned, Drafts. */
  listTop: number
  /** The offline group under the devices. */
  offlineHeight: number
  /** Full height of each device's project rows, by environment id. */
  contentHeights: Readonly<Record<string, number>>
}

export const EMPTY_DEVICE_LIST_LAYOUT: DeviceListLayout = {
  paneHeight: 0,
  listTop: 0,
  offlineHeight: 0,
  contentHeights: {},
}

/**
 * Max height of each open device's project list, the way the desktop sidebar
 * sizes them: a device keeps the shared cap, and the room the short devices
 * leave goes to the ones that overflow it. A device not measured yet is
 * counted at the cap.
 */
export function deviceListMaxHeights(
  layout: DeviceListLayout,
  deviceIds: readonly string[],
  openIds: readonly string[],
  bottomInset = 0,
): Map<string, number> {
  if (!(layout.paneHeight > 0)) return new Map(openIds.map((id) => [id, SESSION_LIST_CAP_PX]))
  const room = layout.paneHeight - layout.listTop - layout.offlineHeight - bottomInset
    - deviceIds.length * DEVICE_CHROME_PX
  const shares = shareListRoom(openIds.map((id) => layout.contentHeights[id] ?? SESSION_LIST_CAP_PX), room)
  return new Map(openIds.map((id, index) => [id, shares[index]!]))
}
