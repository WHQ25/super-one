/** Story helpers for dragging environment headers with the pointer events dnd-kit's PointerSensor reads. */

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))

function pointer(type: string, x: number, y: number, target: EventTarget): void {
  target.dispatchEvent(new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    isPrimary: true,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    clientX: x,
    clientY: y,
  }))
}

/**
 * Press `handle`, move the pointer `deltaY` in steps, and release. `midway`
 * runs once the drag is under way, before the release.
 */
export async function dragBy(handle: HTMLElement, deltaY: number, midway?: () => Promise<void>): Promise<void> {
  const box = handle.getBoundingClientRect()
  const x = box.left + 20
  const y = box.top + box.height / 2
  pointer('pointerdown', x, y, handle)
  const steps = 8
  for (let step = 1; step <= steps; step += 1) {
    pointer('pointermove', x, y + deltaY * (step / steps), document)
    await frame()
  }
  await midway?.()
  pointer('pointerup', x, y + deltaY, document)
  await new Promise((resolve) => setTimeout(resolve, 300))
}

/** Environment ids in list order. */
export function environmentOrder(root: HTMLElement): string[] {
  return [...root.querySelectorAll('[data-environment-id]')].map((node) => node.getAttribute('data-environment-id')!)
}

export function environmentSection(root: HTMLElement, environmentId: string): HTMLElement {
  return root.querySelector<HTMLElement>(`[data-environment-id="${environmentId}"]`)!
}
