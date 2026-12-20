/** Hosts a widget may load scripts and styles from. */
export const CDN_ALLOWED_HOSTS = [
  'cdnjs.cloudflare.com',
  'esm.sh',
  'cdn.jsdelivr.net',
  'unpkg.com',
]

const MAX_ALLOWED_ORIGINS = 16

export function extractOriginFromUri(uri: string): string | null {
  try {
    const parsed = new URL(uri.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

export function sanitizeAllowedOrigins(origins?: readonly string[]): string[] {
  if (!Array.isArray(origins)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const raw of origins) {
    if (typeof raw !== 'string') continue
    const origin = extractOriginFromUri(raw)
    if (!origin || seen.has(origin)) continue
    seen.add(origin)
    result.push(origin)
    if (result.length >= MAX_ALLOWED_ORIGINS) break
  }
  return result
}

export function buildWidgetCsp(allowedOrigins?: readonly string[]): string {
  const cdnOrigins = CDN_ALLOWED_HOSTS.map((host) => `https://${host}`).join(' ')
  const extra = sanitizeAllowedOrigins(allowedOrigins)
  const extraList = extra.length ? ` ${extra.join(' ')}` : ''
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${cdnOrigins}${extraList}`,
    `style-src 'unsafe-inline' ${cdnOrigins}${extraList}`,
    `font-src data: ${cdnOrigins}${extraList}`,
    `img-src data: blob:${extraList}`,
    `media-src data: blob:${extraList}`,
    `connect-src ${extra.length ? extra.join(' ') : "'none'"}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

const CDN_VERSIONS: Record<string, { pattern: RegExp; replacement: string }> = {
  'Chart.js': {
    pattern: /https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/Chart\.js\/[\d.]+\//g,
    replacement: 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.5.0/',
  },
  'three.js': {
    pattern: /https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/three\.js\/[\w.]+\//g,
    replacement: 'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/',
  },
  'd3': {
    pattern: /https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/d3\/[\d.]+\//g,
    replacement: 'https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/',
  },
  'mermaid': {
    pattern: /https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/mermaid\/[\d.]+\//g,
    replacement: 'https://cdnjs.cloudflare.com/ajax/libs/mermaid/11.12.0/',
  },
}

function isAllowedUrl(url: string, extraOrigins?: ReadonlySet<string>): boolean {
  try {
    const parsed = new URL(url)
    if (CDN_ALLOWED_HOSTS.includes(parsed.hostname)) return true
    if (extraOrigins && extraOrigins.has(parsed.origin)) return true
    return false
  } catch {
    return false
  }
}

const EXTERNAL_URL_RE = /(?:<script\b[^>]*\bsrc|<link\b[^>]*\bhref)\s*=\s*["']([^"']+)["']/gi

export function checkCdnViolations(html: string, allowedOrigins?: readonly string[]): string[] {
  const extra = new Set(sanitizeAllowedOrigins(allowedOrigins))
  const violations: string[] = []
  let m: RegExpExecArray | null
  EXTERNAL_URL_RE.lastIndex = 0
  while ((m = EXTERNAL_URL_RE.exec(html))) {
    const url = m[1]
    if (url.startsWith('http') && !isAllowedUrl(url, extra)) {
      violations.push(url)
    }
  }
  return violations
}

function stripBlockedResources(html: string, extraOrigins?: ReadonlySet<string>): string {
  html = html.replace(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>[\s\S]*?<\/script>/gi, (match, url) => {
    return isAllowedUrl(url, extraOrigins) ? match : ''
  })
  html = html.replace(/<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*\/?>/gi, (match, url) => {
    return isAllowedUrl(url, extraOrigins) ? match : ''
  })
  return html
}

export function rewriteCdnUrls(html: string, allowedOrigins?: readonly string[]): string {
  for (const entry of Object.values(CDN_VERSIONS)) {
    html = html.replace(entry.pattern, entry.replacement)
  }
  const extra = new Set(sanitizeAllowedOrigins(allowedOrigins))
  html = stripBlockedResources(html, extra)
  return html
}
