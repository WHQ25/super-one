import { describe, expect, it } from 'vitest'
import { buildWidgetCsp, sanitizeAllowedOrigins } from './cdn-allowlist'
import { buildWidgetSrcdoc, buildWidgetStreamShellSrcdoc } from './widget-srcdoc'
import { extractFinalWidgetParts, prepareWidgetStreamPreview } from './widget-stream-preview'

describe('prepareWidgetStreamPreview', () => {
  it('strips scripts, dangerous tags, inline event handlers, and unsafe URLs', () => {
    const dirty = [
      '<div onclick="alert(1)" data-ok="yes">',
      '<img src="x" onerror="fetch(\'https://evil.example\')">',
      '<a href="javascript:alert(1)">bad</a>',
      '<a href="https://example.com">good</a>',
      '<iframe src="https://evil.example"></iframe>',
      '<link rel="stylesheet" href="https://evil.example/a.css">',
      '<script>alert(1)</script>',
      '</div>',
    ].join('')
    const clean = prepareWidgetStreamPreview(dirty)
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('onerror')
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('<iframe')
    expect(clean).not.toContain('<link')
    expect(clean).not.toContain('<script')
    expect(clean).toContain('data-ok="yes"')
    expect(clean).toContain('href="https://example.com"')
  })

  it('closes open styles, strips trailing incomplete tags and comments, and closes svg', () => {
    const partial = '<style>:root { --x: 1; /* cut</style><svg viewBox="0 0 10 10"><rect width="10" height="10"/><g style="fill:re'
    const out = prepareWidgetStreamPreview(partial)
    expect(out).toContain(':host {')
    expect(out).not.toContain('<g style="fill:re')
    expect(out.endsWith('</svg>')).toBe(true)

    const unclosedStyle = '<style>@import url(https://evil.example/x.css); .a { color: red; /* wip'
    const styleOut = prepareWidgetStreamPreview(unclosedStyle)
    expect(styleOut).not.toContain('@import')
    expect(styleOut).toContain('*/</style>')

    const unclosedComment = '<div>ok</div><!-- streaming comment'
    expect(prepareWidgetStreamPreview(unclosedComment)).toBe('<div>ok</div>')
  })

  it('replaces canvas elements with safe placeholders', () => {
    const out = prepareWidgetStreamPreview('<canvas id="c1" width="320" height="180"></canvas>')
    expect(out).not.toContain('<canvas')
    expect(out).toContain('id="c1"')
    expect(out).toContain('width:320px;')
    expect(out).toContain('height:180px;')
  })
})

describe('extractFinalWidgetParts and strict widget CSP', () => {
  it('separates safe markup and ordered scripts for persistent streaming finalization', () => {
    const html = '<div id="app"><canvas id="c"></canvas></div><script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.0/chart.umd.js"></script><script src="https://evil.example/x.js"></script><script>window.ok=1</script>'
    const parts = extractFinalWidgetParts(html)
    expect(parts.fallbackToSrcdoc).toBe(false)
    if (parts.fallbackToSrcdoc) return
    expect(parts.markup).toContain('<canvas id="c"></canvas>')
    expect(parts.markup).not.toContain('<script')
    expect(parts.scripts).toEqual([
      { src: 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.5.0/chart.umd.js' },
      { code: 'window.ok=1' },
    ])
  })

  it('falls back to full srcdoc for full HTML documents or document.write', () => {
    expect(extractFinalWidgetParts('<!doctype html><html><body>hi</body></html>')).toEqual({ fallbackToSrcdoc: true })
    expect(extractFinalWidgetParts('<script>document.write("x")</script>')).toEqual({ fallbackToSrcdoc: true })
  })

  it('enforces zero-network default CSP and allows explicit template origins only when valid', () => {
    const strict = buildWidgetCsp()
    expect(strict).toContain("default-src 'none'")
    expect(strict).toContain("connect-src 'none'")
    expect(strict).toContain('img-src data: blob:')
    expect(strict).toContain('https://cdnjs.cloudflare.com')

    expect(sanitizeAllowedOrigins(['https://api.example.com/v1', 'javascript:alert(1)', 'http://localhost:8080/data'])).toEqual([
      'https://api.example.com',
      'http://localhost:8080',
    ])
    const withExtra = buildWidgetCsp(['https://api.example.com/v1'])
    expect(withExtra).toContain('connect-src https://api.example.com')
    expect(withExtra).toContain('img-src data: blob: https://api.example.com')

    expect(buildWidgetSrcdoc('<div>ok</div>', false)).toContain('http-equiv="Content-Security-Policy"')
    expect(buildWidgetStreamShellSrcdoc(false)).toContain('widget-stream-finalize')
    expect(buildWidgetStreamShellSrcdoc(false)).toContain('securitypolicyviolation')
  })
})
