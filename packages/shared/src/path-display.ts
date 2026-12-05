const HOME_RE = /^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Z]:\\Users\\[^\\]+)/

function stripTrailingSlash(p: string): string {
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p
}

function posixRelative(from: string, to: string): string | null {
  const a = stripTrailingSlash(to)
  const b = stripTrailingSlash(from)
  if (!a.startsWith('/') || !b.startsWith('/')) return null
  if (a === b) return '.'
  const aParts = a.split('/').filter(Boolean)
  const bParts = b.split('/').filter(Boolean)
  let i = 0
  while (i < aParts.length && i < bParts.length && aParts[i] === bParts[i]) i++
  const ups = bParts.length - i
  const rest = aParts.slice(i)
  const parts: string[] = []
  for (let k = 0; k < ups; k++) parts.push('..')
  parts.push(...rest)
  return parts.length === 0 ? '.' : parts.join('/')
}

export function shortenPath(absolutePath: string, cwd?: string | null, homedir?: string | null): string {
  if (!absolutePath) return absolutePath

  const candidates: string[] = [absolutePath]

  if (cwd) {
    const rel = posixRelative(cwd, absolutePath)
    if (rel != null) candidates.push(rel)
  }

  if (homedir && absolutePath === homedir) {
    candidates.push('~')
  } else if (homedir && absolutePath.startsWith(homedir + '/')) {
    candidates.push('~/' + absolutePath.slice(homedir.length + 1))
  } else {
    const homeMatch = absolutePath.match(HOME_RE)
    if (homeMatch) {
      candidates.push('~' + absolutePath.slice(homeMatch[0].length))
    }
  }

  return candidates.reduce((a, b) => (a.length <= b.length ? a : b))
}

export function homePath(absolutePath: string): string {
  return absolutePath.replace(HOME_RE, '~')
}


function encodePathForUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  return encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F')
}

/**
 * The desktop's `local-file://` URL for an absolute path — the scheme the
 * renderer loads project and session-zone media through. One definition for
 * both processes: the main process hands these out for zone media and the
 * renderer builds them for local files, and they have to agree on encoding.
 */
export function toLocalFileUrl(filePath: string): string {
  const encoded = encodePathForUrl(filePath)
  return /^[A-Za-z]:/.test(encoded) ? `local-file:///${encoded}` : `local-file://${encoded}`
}

export function mediaServerUrl(filePath: string, serverPort: number): string {
  const encoded = encodePathForUrl(filePath)
  const withRoot = encoded.startsWith('/') ? encoded : `/${encoded}`
  return `http://127.0.0.1:${serverPort}${withRoot}`
}

/** Slash a file URL inserts before a Windows drive (`/C:/x`). */
const LEADING_WINDOWS_DRIVE_SLASH = /^\/([A-Za-z]:)/
const FILE_URI_PREFIX = /^file:\/\//i
/** `file://localhost/C:/x` names a local path; the host is not part of it. */
const LOCALHOST_FILE_HOST = /^localhost(?=\/)/i

/**
 * Drop the slash in front of a Windows drive.
 *
 * `file:///C:/x` and a slash-led chat link (`/C:/x`) both carry it. Windows
 * resolves that form against the current drive (`D:\C:\x`).
 */
export function stripLeadingWindowsDriveSlash(path: string): string {
  return path.replace(LEADING_WINDOWS_DRIVE_SLASH, '$1')
}

export function urlPathnameToFilePath(pathname: string): string {
  const decoded = decodeURIComponent(pathname)
  return stripLeadingWindowsDriveSlash(decoded)
}

/**
 * Filesystem path a `file:` URI names, or null when `raw` is not one.
 *
 * `file:///C:/x` and `file://localhost/C:/x` are both `C:/x`. The prefix is
 * taken off as text, not with `URL`, so a `#` or `?` in the name stays in the
 * path. Percent-encoding is decoded when the escape is valid.
 */
export function fileUriToPath(raw: string): string | null {
  const trimmed = raw.trim()
  if (!FILE_URI_PREFIX.test(trimmed)) return null
  let path = trimmed.replace(FILE_URI_PREFIX, '').replace(LOCALHOST_FILE_HOST, '')
  try {
    path = decodeURIComponent(path)
  } catch {
    // A half-escaped name is still the path the caller handed us.
  }
  return stripLeadingWindowsDriveSlash(path)
}

/**
 * {@link fileUriToPath} for a value that may already be a plain path.
 * Anything that is not a `file:` URI is returned trimmed and unchanged.
 */
export function stripFileUri(raw: string): string {
  const trimmed = raw.trim()
  return fileUriToPath(trimmed) ?? trimmed
}

/** The absolute path a `local-file://` URL names, or null for any other URL. */
export function localFileUrlToPath(url: string): string | null {
  if (!url.startsWith('local-file://')) return null
  try {
    return urlPathnameToFilePath(new URL(url).pathname)
  } catch {
    return null
  }
}
