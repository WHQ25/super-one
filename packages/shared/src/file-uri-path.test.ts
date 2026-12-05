/**
 * One decoder for `file:` URIs. Copies of the drive-letter slash strip kept
 * showing up after media previews and chat links failed on Windows: a pathname
 * `/C:/x` is resolved against the current drive. `015ee1b42` put the strip in
 * `urlPathnameToFilePath`; later call sites pasted it again, and
 * `replace(/^file:\/\//)` never strips the slash at all.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { fileUriToPath, stripFileUri, urlPathnameToFilePath } from './path-display'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
const THIS_FILE = 'packages/shared/src/file-uri-path.test.ts'
const CANONICAL = 'packages/shared/src/path-display.ts'
/** Log redaction, not a path the app opens. */
const NAIVE_PREFIX_ALLOW = new Set(['apps/mobile/src/ui/video-player.tsx'])

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'out',
  'coverage',
  '.git',
  '.next',
  'storybook-static',
  'android',
  'ios',
  '.expo',
  'build',
  '.turbo',
])

const LOCAL_DECODER = /function (?:stripFileUri|fileUriToPath|fileUriPath|stripAntigravityFileUri)\b/
const DRIVE_SLASH_STRIP = /\.replace\(\/\^\\\/\(\[A-Za-z]:\)\/|\.replace\(\/\^\\\/\(\?=\[A-Za-z]:|\/\^\\\/\[A-Za-z]:\\\//
const NAIVE_FILE_PREFIX = /\.replace\(\/\^file:\\\/\\\//

/**
 * Lines that reimplement file-URI decoding. The message names the function to call.
 */
export function fileUriViolations(source: string, file: string): string[] {
  const fix = `${file}: decode with fileUriToPath or stripFileUri from @superone/shared/path-display (a copied strip leaves /C:/x, which Windows resolves against the current drive)`
  if (file === CANONICAL) return []
  const copied = LOCAL_DECODER.test(source) || DRIVE_SLASH_STRIP.test(source)
  const naive = !NAIVE_PREFIX_ALLOW.has(file) && NAIVE_FILE_PREFIX.test(source)
  return copied || naive ? [fix] : []
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.') && entry.name !== '.storybook') return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : sourceFiles(path)
    return /\.(?:[cm]?[jt]sx?)$/.test(entry.name) ? [path] : []
  })
}

describe('fileUriToPath', () => {
  it('strips the slash a file URL puts before a Windows drive', () => {
    expect(fileUriToPath('file:///C:/Users/me/q4.pdf')).toBe('C:/Users/me/q4.pdf')
    expect(fileUriToPath('file://localhost/C:/Users/me/q4.pdf')).toBe('C:/Users/me/q4.pdf')
    expect(urlPathnameToFilePath('/C:/Users/me/a.png')).toBe('C:/Users/me/a.png')
    // The check that shipped before 015ee1b42. `/C:/...` is not `C:/...`.
    expect('file:///C:/Users/me/q4.pdf'.replace(/^file:\/\//i, '')).toBe('/C:/Users/me/q4.pdf')
  })

  it('decodes a posix file URI and leaves non-file text alone', () => {
    expect(fileUriToPath('file:///Users/me/My%20Logs/task-2.log')).toBe('/Users/me/My Logs/task-2.log')
    expect(fileUriToPath('file:///Users/me/a#b.txt')).toBe('/Users/me/a#b.txt')
    expect(fileUriToPath('https://example.com/q4.pdf')).toBeNull()
    expect(stripFileUri('  /tmp/already.png  ')).toBe('/tmp/already.png')
    expect(stripFileUri('file:///F:/proj/x.md')).toBe('F:/proj/x.md')
  })
})

describe('file URI decoder ratchet', () => {
  it('rejects the copied strip and the naive file:// prefix replace', () => {
    const copied = `
function stripFileUri(rawPath: string): string {
  try {
    return decodeURIComponent(new URL(rawPath).pathname).replace(/^\\/([A-Za-z]:)/, '$1')
  } catch {
    return rawPath.replace(/^file:\\/\\//i, '')
  }
}
`
    const naive = `const imagePath = parsed.imagePath.trim().replace(/^file:\\/\\//i, '')`
    expect(fileUriViolations(copied, 'copied.ts').length).toBeGreaterThan(0)
    expect(fileUriViolations(naive, 'media-tools.ts')[0]).toContain('fileUriToPath')
    expect(fileUriViolations(readFileSync(join(REPO, CANONICAL), 'utf8'), CANONICAL)).toEqual([])
  })

  it('keeps decoding in path-display.ts', () => {
    const offenders = sourceFiles(REPO).flatMap((path) => {
      const file = relative(REPO, path)
      if (file === THIS_FILE) return []
      return fileUriViolations(readFileSync(path, 'utf8'), file)
    })
    expect(offenders).toEqual([])
  })
})
