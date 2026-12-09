import type { ChatMessageContext } from '@superone/shared/agent-types'
import { BROWSER_ANNOTATION_CONTEXT_PREFIX } from '@superone/shared/user-message-parts'

export interface BrowserStyleChange {
  property: string
  previousValue: string
  value: string
}

export interface BrowserAnnotation {
  id: string
  kind: 'element' | 'region'
  selector: string | null
  comment: string
  pageUrl: string
  pageTitle: string
  screenshot: string | null
  styleChanges: BrowserStyleChange[]
}

export function buildBrowserAnnotationText(a: BrowserAnnotation): string {
  const lines = ['<browser_annotation>']
  const title = a.pageTitle.trim() || a.pageUrl.trim()
  if (title) lines.push(`Page: ${title}`)
  if (a.kind === 'element' && a.selector) lines.push(`Element: ${a.selector}`)
  else lines.push('Region: a marked rectangular area of the page')
  if (a.comment.trim()) lines.push(`Comment: ${a.comment.trim()}`)
  if (a.styleChanges.length > 0) {
    lines.push('Requested visual changes:')
    for (const c of a.styleChanges) {
      lines.push(`- ${c.property}: ${c.previousValue || '(unset)'} → ${c.value}`)
    }
  }
  if (a.screenshot) lines.push('The attached screenshot is the annotated area.')
  lines.push('</browser_annotation>')
  return lines.join('\n')
}

/** How a sent annotation shows on the user bubble: a context chip holding the text the model read. */
export function browserAnnotationContext(a: BrowserAnnotation): ChatMessageContext {
  return {
    appId: `${BROWSER_ANNOTATION_CONTEXT_PREFIX}${a.id}`,
    appName: a.pageTitle.trim() || a.pageUrl.trim(),
    summary: a.comment.trim() || (a.kind === 'element' ? a.selector ?? '' : ''),
    content: buildBrowserAnnotationText(a),
  }
}
