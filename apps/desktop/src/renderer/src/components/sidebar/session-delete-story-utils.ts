/**
 * Stories only. Red reads poorly on the vivid selected fill, so a deleting
 * glyph on a selected row must not resolve to this color.
 */
export function destructiveColor(container: HTMLElement): string {
  const probe = document.createElement('span')
  probe.className = 'text-destructive'
  container.appendChild(probe)
  const color = getComputedStyle(probe).color
  probe.remove()
  return color
}
