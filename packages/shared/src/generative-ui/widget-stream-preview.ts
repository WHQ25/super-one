import { rewriteCdnUrls } from './cdn-allowlist'

const DANGEROUS_TAGS = ['iframe', 'object', 'embed', 'base', 'meta', 'link']
const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction'])
const ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function isUnsafeUrl(value: string): boolean {
  let normalized = ''
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 32) continue
    normalized += value[i]
  }
  const lower = normalized.toLowerCase()
  return lower.startsWith('javascript:') || lower.startsWith('vbscript:') || lower.startsWith('data:text/html')
}

function sanitizeInlineStyle(value: string): string {
  return value
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/url\s*\(\s*(['"]?)(?!data:image\/)[^)]*\1\s*\)/gi, 'none')
}

function sanitizeStyleBlock(css: string): string {
  return css
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
}

function canvasToPlaceholder(_match: string, attrs: string): string {
  const id = attrs.match(/\bid\s*=\s*["']([^"']+)/i)?.[1]
  const cls = attrs.match(/\bclass\s*=\s*["']([^"']+)/i)?.[1]
  const existingStyle = sanitizeInlineStyle(attrs.match(/\bstyle\s*=\s*["']([^"']*)/i)?.[1] || '')
  const wAttr = attrs.match(/\bwidth\s*=\s*["']?(\d+)/i)?.[1]
  const hAttr = attrs.match(/\bheight\s*=\s*["']?(\d+)/i)?.[1]
  let sizeStyle = ''
  if (!existingStyle.includes('width')) sizeStyle += wAttr ? `width:${wAttr}px;` : 'width:100%;'
  if (!existingStyle.includes('height')) sizeStyle += hAttr ? `height:${hAttr}px;` : 'height:100%;'
  const placeholderStyle = 'background:var(--color-background-secondary);border-radius:var(--border-radius-md,8px);animation:_pulse 2s ease-in-out infinite;'
  const finalStyle = `${existingStyle};${sizeStyle}${placeholderStyle}`
  const idAttr = id ? ` id="${escapeAttr(id)}"` : ''
  const clsAttr = cls ? ` class="${escapeAttr(cls)}"` : ''
  return `<div${idAttr}${clsAttr} style="${escapeAttr(finalStyle)}"></div>`
}

function sanitizeAttrs(rawAttrs: string): string {
  const kept: string[] = []
  ATTR_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ATTR_RE.exec(rawAttrs))) {
    const name = match[1]
    const lower = name.toLowerCase()
    if (lower.startsWith('on')) continue
    const rawValue = match[2] ?? match[3] ?? match[4]
    if (rawValue === undefined) {
      kept.push(name)
      continue
    }
    if (URL_ATTRS.has(lower) && isUnsafeUrl(rawValue)) continue
    const cleanValue = lower === 'style' ? sanitizeInlineStyle(rawValue) : rawValue
    kept.push(`${name}="${escapeAttr(cleanValue)}"`)
  }
  return kept.length ? ` ${kept.join(' ')}` : ''
}

function stripTrailingIncompleteTag(html: string): string {
  const lastLt = html.lastIndexOf('<')
  if (lastLt === -1) return html
  const lastGt = html.lastIndexOf('>')
  if (lastGt > lastLt) return html
  return html.slice(0, lastLt)
}

function stripUnclosedComment(html: string): string {
  const lastOpen = html.lastIndexOf('<!--')
  if (lastOpen === -1) return html
  const lastClose = html.indexOf('-->', lastOpen + 4)
  if (lastClose !== -1) return html
  return html.slice(0, lastOpen)
}

function stripScripts(html: string): string {
  html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  const openIndex = html.search(/<script(?:\s|>|$)/i)
  if (openIndex !== -1) html = html.slice(0, openIndex)
  return html
}

function extractStyles(html: string): { body: string; styles: string[] } {
  const styles: string[] = []
  let result = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_m, _a, css: string) => {
    const token = `__SO_STYLE_${styles.length}__`
    styles.push(`<style>${sanitizeStyleBlock(css)}</style>`)
    return token
  })
  const openMatch = /<style\b[^>]*>/i.exec(result)
  if (openMatch) {
    let trailingCss = result.slice(openMatch.index + openMatch[0].length)
    const commentStart = trailingCss.lastIndexOf('/*')
    if (commentStart !== -1 && trailingCss.indexOf('*/', commentStart + 2) === -1) {
      trailingCss += '*/'
    }
    const token = `__SO_STYLE_${styles.length}__`
    styles.push(`<style>${sanitizeStyleBlock(trailingCss)}</style>`)
    result = result.slice(0, openMatch.index) + token
  }
  return { body: result, styles }
}

function stripDangerousTags(html: string): string {
  for (const tag of DANGEROUS_TAGS) {
    html = html.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi'), '')
    html = html.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), '')
  }
  return html
}

function closeUnclosedSvg(html: string): string {
  const opens = (html.match(/<svg(?:\s|>)/gi) || []).length
  const closes = (html.match(/<\/svg>/gi) || []).length
  for (let i = closes; i < opens; i++) html += '</svg>'
  return html
}

export function prepareWidgetStreamPreview(html: string): string {
  let out = html.replace(/:root\s*\{/g, ':host {')
  out = stripScripts(out)
  out = stripUnclosedComment(out)
  const { body, styles } = extractStyles(out)
  let cleanBody = stripTrailingIncompleteTag(body)
  cleanBody = cleanBody.replace(/<canvas\b([^>]*)>[\s\S]*?<\/canvas>/gi, canvasToPlaceholder)
  cleanBody = cleanBody.replace(/<canvas\b([^>]*)\/?>/gi, canvasToPlaceholder)
  cleanBody = stripDangerousTags(cleanBody)
  cleanBody = cleanBody.replace(/<([a-zA-Z][\w:-]*)(\s[^>]*?)?(\s*\/?)>/g, (_m, tag: string, attrs = '', selfClose = '') => {
    const cleaned = attrs ? sanitizeAttrs(attrs) : ''
    return `<${tag}${cleaned}${selfClose}>`
  })
  cleanBody = closeUnclosedSvg(cleanBody)
  for (let i = 0; i < styles.length; i++) {
    cleanBody = cleanBody.replace(`__SO_STYLE_${i}__`, () => styles[i])
  }
  return cleanBody
}

export interface ExtractedWidgetScript {
  src?: string
  type?: string
  code?: string
}

export type FinalWidgetParts =
  | { fallbackToSrcdoc: true }
  | { fallbackToSrcdoc: false; markup: string; scripts: ExtractedWidgetScript[] }

export function extractFinalWidgetParts(html: string): FinalWidgetParts {
  if (/<!doctype\b|<html\b|<body\b|document\.write\s*\(/i.test(html)) {
    return { fallbackToSrcdoc: true }
  }
  const safe = rewriteCdnUrls(html)
  const scripts: ExtractedWidgetScript[] = []
  const markup = safe.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (_match, attrs: string, body: string) => {
    const src = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1]
    const type = attrs.match(/\btype\s*=\s*["']([^"']+)["']/i)?.[1]
    if (src) {
      scripts.push({ src, ...(type ? { type } : {}) })
    } else if (body.trim()) {
      scripts.push({ code: body, ...(type ? { type } : {}) })
    }
    return ''
  })
  return { fallbackToSrcdoc: false, markup, scripts }
}
