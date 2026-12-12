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
  return shareMeasuredRoom(openIds, layout.contentHeights, room)
}

/** A host heading in project focus (32) and the 6pt under its group. */
export const FOCUS_ENVIRONMENT_CHROME_PX = 38
/** The 4pt under each checkout's list in project focus. */
export const FOCUS_CHECKOUT_CHROME_PX = 4

/** What project focus has measured around its checkout lists. None of it moves when a list's height changes. */
export interface FocusListLayout {
  /** The focus scroll viewport. Zero until it is laid out. */
  paneHeight: number
  /** Scroll content above the checkout lists: top padding, Pinned, Drafts. */
  listTop: number
  /** Groups without a list to size: an offline host's notice, a folded host's heading. */
  staticHeights: Readonly<Record<string, number>>
  /** Full height of each checkout's list, notices included, by checkout key. */
  contentHeights: Readonly<Record<string, number>>
}

export const EMPTY_FOCUS_LIST_LAYOUT: FocusListLayout = {
  paneHeight: 0,
  listTop: 0,
  staticHeights: {},
  contentHeights: {},
}

/**
 * Max height of each checkout list in project focus, sized like the drawer's
 * devices: every list keeps what it needs up to the cap, and the room the short
 * lists leave goes to the ones that overflow. One list takes the whole pane.
 */
export function focusListMaxHeights(
  layout: FocusListLayout,
  listKeys: readonly string[],
  headingCount: number,
  bottomInset = 0,
): Map<string, number> {
  if (!(layout.paneHeight > 0)) return new Map(listKeys.map((key) => [key, SESSION_LIST_CAP_PX]))
  const staticPx = Object.values(layout.staticHeights).reduce((sum, height) => sum + height, 0)
  const room = layout.paneHeight - layout.listTop - bottomInset - staticPx
    - headingCount * FOCUS_ENVIRONMENT_CHROME_PX - listKeys.length * FOCUS_CHECKOUT_CHROME_PX
  return shareMeasuredRoom(listKeys, layout.contentHeights, room)
}

/** A list not measured yet is counted at the cap. */
function shareMeasuredRoom(ids: readonly string[], contentHeights: Readonly<Record<string, number>>, room: number): Map<string, number> {
  const shares = shareListRoom(ids.map((id) => contentHeights[id] ?? SESSION_LIST_CAP_PX), room)
  return new Map(ids.map((id, index) => [id, shares[index]!]))
}
