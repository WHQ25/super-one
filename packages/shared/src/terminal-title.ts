const WINDOWS_EXE_TITLE_RE = /^([A-Za-z]:\\[^<>:"|?*\r\n]*?\.exe)(\s.*)?$/i
const POWERSHELL_TITLE_RE = /(?:^|[\s\\/-])(pwsh|powershell)(?:\.exe)?(?=$|[\s-])/i

export function isPowerShellTitle(title: string): boolean {
  return POWERSHELL_TITLE_RE.test(title.trim())
}

export function formatTerminalTitle(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const match = WINDOWS_EXE_TITLE_RE.exec(trimmed)
  if (!match) return trimmed
  const exePath = match[1]
  const rest = match[2] ?? ''
  const base = exePath.split('\\').pop() ?? exePath
  const name = base.slice(0, -4)
  return `${name}${rest}`
}
