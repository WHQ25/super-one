/** Height a sidebar list keeps before it scrolls. Tailwind `max-h-64` at the default 16px root. */
export const SESSION_LIST_CAP_PX = 256

/**
 * Splits `room` between lists that each need `demands[i]`. Every list first
 * takes what it needs up to the cap. Any room left goes to the lists that
 * still overflow: each round fills the smallest remaining need evenly, or
 * splits the rest evenly when it cannot. A list that fits may use the room
 * nobody claimed, so it never scrolls while the pane has space.
 */
export function shareListRoom(demands: readonly number[], room: number): number[] {
  const shares = demands.map((demand) => Math.min(demand, SESSION_LIST_CAP_PX))
  let left = Math.max(0, room - shares.reduce((sum, share) => sum + share, 0))
  const need = (index: number) => demands[index]! - shares[index]!
  const order = demands.map((_, index) => index).sort((a, b) => need(a) - need(b))
  order.forEach((index, rank) => {
    const even = rank === order.length - 1 ? left : Math.floor(left / (order.length - rank))
    const given = Math.min(need(index), even)
    shares[index] = shares[index]! + given
    left -= given
  })
  const cut = demands.map((demand, index) => shares[index]! < demand)
  const level = Math.max(0, ...shares.filter((_, index) => cut[index]))
  return shares.map((share, index) => (cut[index] ? share : Math.max(level, share + left)))
}
