export const BOT_COMPOSER_EXPAND_LINE_RATIO = 1.4
export const BOT_COMPOSER_COLLAPSE_LINE_RATIO = 1.2
export const BOT_COMPOSER_COLLAPSE_WIDTH_BUFFER = 24

export interface BotEditorMultilineInput {
  prev: boolean
  text: string
  hasMultipleBlocks: boolean
  contentHeight: number
  lineHeight: number
  inlineContentWidth: number | null
  singleLineWidth: number | null
}

export function computeSingleLineWidth({
  containerWidth,
  leadingWidth,
  trailingWidth,
  columnGap,
}: {
  containerWidth: number
  leadingWidth: number
  trailingWidth: number
  columnGap: number
}): number | null {
  if (containerWidth <= 0) return null
  const gapCount = (leadingWidth > 0 ? 1 : 0) + (trailingWidth > 0 ? 1 : 0)
  return Math.max(0, containerWidth - leadingWidth - trailingWidth - columnGap * gapCount)
}

export function measureInlineContentWidth(el: HTMLElement): number | null {
  if (typeof document === 'undefined' || typeof document.createRange !== 'function') return null
  const range = document.createRange()
  range.selectNodeContents(el)
  if (range.getClientRects().length === 0) return null
  return range.getBoundingClientRect().width
}

export function hasBotComposerTopContent(el: HTMLElement | null): boolean {
  if (!el) return false
  return el.childElementCount > 0 || Boolean(el.textContent?.trim())
}

export function resolveBotEditorMultiline({
  prev,
  text,
  hasMultipleBlocks,
  contentHeight,
  lineHeight,
  inlineContentWidth,
  singleLineWidth,
}: BotEditorMultilineInput): boolean {
  if (!text) return false
  if (text.includes('\n') || hasMultipleBlocks) return true
  const safeLineHeight = lineHeight > 0 ? lineHeight : 24
  if (contentHeight > safeLineHeight * BOT_COMPOSER_EXPAND_LINE_RATIO) return true
  if (!prev) return false
  if (contentHeight > safeLineHeight * BOT_COMPOSER_COLLAPSE_LINE_RATIO) return true
  if (singleLineWidth === null || singleLineWidth <= 0 || inlineContentWidth === null) return true
  return inlineContentWidth > singleLineWidth - BOT_COMPOSER_COLLAPSE_WIDTH_BUFFER
}
