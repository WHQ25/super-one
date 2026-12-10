/**
 * The image composer's prompt keeps each chip it shows as a token: the id of
 * a reference image or an editor mark between two private-use characters
 * nobody types. The request replaces each token with the name the receiver
 * knows the thing by.
 */
const OPEN = ''
const CLOSE = ''
const TOKEN = /([^]*)/g

export const promptToken = (id: string) => `${OPEN}${id}${CLOSE}`

export type PromptPart = { text: string } | { token: string }

/** Text runs and tokens in order; text never contains a token. */
export function splitPrompt(prompt: string): PromptPart[] {
  const parts: PromptPart[] = []
  let last = 0
  for (const match of prompt.matchAll(TOKEN)) {
    if (match.index > last) parts.push({ text: prompt.slice(last, match.index) })
    parts.push({ token: match[1]! })
    last = match.index + match[0].length
  }
  if (last < prompt.length) parts.push({ text: prompt.slice(last) })
  return parts
}

export function promptTokenIds(prompt: string): string[] {
  return Array.from(prompt.matchAll(TOKEN), (match) => match[1]!)
}

/**
 * Brings the prompt in line with what it can mention: tokens of things that are gone are
 * dropped with the space after them, and each one the prompt does not mention yet is
 * appended, followed by a space to keep typing after it.
 */
export function reconcilePromptTokens(prompt: string, ids: readonly string[]): string {
  const live = new Set(ids)
  let next = prompt.replace(new RegExp(`${TOKEN.source} ?`, 'g'), (whole, id: string) => (live.has(id) ? whole : ''))
  const mentioned = new Set(promptTokenIds(next))
  for (const id of ids) {
    if (mentioned.has(id)) continue
    next += `${next && !/\s$/.test(next) ? ' ' : ''}${promptToken(id)} `
  }
  return next
}

/** The prompt for the request, each token replaced by `name(id)`; empty when the user wrote nothing besides the chips. */
export function resolvePromptTokens(prompt: string, name: (id: string) => string): string {
  if (!prompt.replace(TOKEN, '').trim()) return ''
  return prompt.replace(TOKEN, (_, id: string) => name(id)).trim()
}

/** True when a prompt holds a token, which no request may carry. */
export const hasPromptToken = (prompt: string) => promptTokenIds(prompt).length > 0

/** Things the prompt deleted, by id, with what restores them. */
export type RemovedByPrompt<T> = Map<string, T>

/**
 * A list after a prompt edit: an item whose chip was deleted goes (and is kept in `removed` with
 * its index), and one whose chip the prompt brings back, by its own undo, returns where it was.
 * Returns the same list when nothing changed.
 */
export function applyPromptItems<T extends { id: string }>(items: T[], prompt: string, next: string, removed: RemovedByPrompt<{ index: number; item: T }>): T[] {
  const before = new Set(promptTokenIds(prompt))
  const after = new Set(promptTokenIds(next))
  let result = items
  for (const id of before) {
    if (after.has(id)) continue
    // The index in the list as it was, so items restored together land in their old order.
    const index = items.findIndex((item) => item.id === id)
    if (index < 0) continue
    removed.set(id, { index, item: items[index]! })
    result = result.filter((item) => item.id !== id)
  }
  const returning = [...after].filter((id) => !before.has(id) && removed.has(id))
    .sort((x, y) => removed.get(x)!.index - removed.get(y)!.index)
  for (const id of returning) {
    const saved = removed.get(id)!
    removed.delete(id)
    if (result.some((item) => item.id === id)) continue
    result = [...result]
    result.splice(Math.min(saved.index, result.length), 0, saved.item)
  }
  return result
}
