import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

function isRegularFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile()
  } catch {
    return false
  }
}

export async function isRegularFileAsync(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

function parseXmlIconName(xml: string): string | null {
  for (const key of ['CFBundleIconFile', 'CFBundleIconName'] as const) {
    const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(xml)
    if (match?.[1]?.trim()) return match[1].trim()
  }
  return null
}

function extractPlistIconKey(obj: Record<string, unknown>): string | null {
  for (const key of ['CFBundleIconFile', 'CFBundleIconName'] as const) {
    const v = obj[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return null
}

function icnsCandidates(resources: string, iconName: string): string[] {
  const base = iconName.replace(/\.icns$/i, '')
  return [
    join(resources, `${base}.icns`),
    join(resources, iconName.endsWith('.icns') ? iconName : `${iconName}.icns`),
    join(resources, iconName),
  ]
}

function scoreIcnsEntry(name: string): number {
  const n = name.toLowerCase()
  if (n === 'app.icns' || n === 'appicon.icns') return 100
  if (n.startsWith('appicon')) return 90
  if (n === 'icon.icns') return 80
  if (n.includes('appicon') || n.includes('application')) return 70
  if (n.includes('file') || n.includes('doc') || n.includes('document')) return 0
  if (n.startsWith('icon_')) return 10
  if (n.includes('icon')) return 40
  return 20
}

function pickBestIcnsEntry(entries: string[]): string | null {
  if (entries.length === 0) return null
  entries.sort((a, b) => scoreIcnsEntry(b) - scoreIcnsEntry(a) || a.localeCompare(b))
  const best = entries[0]!
  if (scoreIcnsEntry(best) <= 0 && entries.length > 1) {
    return entries.find((e) => scoreIcnsEntry(e) > 0) ?? best
  }
  return best
}

async function readPlistIconNameAsync(appPath: string): Promise<string | null> {
  const infoPath = join(appPath, 'Contents', 'Info.plist')
  try {
    const raw = await readFile(infoPath, 'utf8')
    if (raw.includes('<?xml') || raw.includes('<plist')) {
      const fromXml = parseXmlIconName(raw)
      if (fromXml) return fromXml
    }
  } catch {
    return null
  }
  try {
    const { stdout } = await execFileAsync('plutil', ['-convert', 'json', '-o', '-', infoPath], {
      encoding: 'utf8',
      timeout: 800,
    })
    return extractPlistIconKey(JSON.parse(stdout) as Record<string, unknown>)
  } catch {
    return null
  }
}

function readPlistIconNameSync(appPath: string): string | null {
  const infoPath = join(appPath, 'Contents', 'Info.plist')
  if (!existsSync(infoPath)) return null
  try {
    const raw = readFileSync(infoPath, 'utf8')
    if (raw.includes('<?xml') || raw.includes('<plist')) {
      const fromXml = parseXmlIconName(raw)
      if (fromXml) return fromXml
    }
  } catch {
    return null
  }
  try {
    const raw = execFileSync('plutil', ['-convert', 'json', '-o', '-', infoPath], {
      encoding: 'utf8',
      timeout: 800,
    })
    return extractPlistIconKey(JSON.parse(raw) as Record<string, unknown>)
  } catch {
    return null
  }
}

export async function findIcnsPathAsync(appPath: string): Promise<string | null> {
  const resources = join(appPath, 'Contents', 'Resources')
  const iconName = await readPlistIconNameAsync(appPath)
  if (iconName) {
    for (const c of icnsCandidates(resources, iconName)) {
      if (await isRegularFileAsync(c)) return c
    }
  }
  try {
    const entries = (await readdir(resources)).filter((e) => e.toLowerCase().endsWith('.icns'))
    const pick = pickBestIcnsEntry(entries)
    if (!pick) return null
    const path = join(resources, pick)
    return (await isRegularFileAsync(path)) ? path : null
  } catch {
    return null
  }
}

export function findIcnsPathSync(appPath: string): string | null {
  const resources = join(appPath, 'Contents', 'Resources')
  if (!existsSync(resources)) return null
  const iconName = readPlistIconNameSync(appPath)
  if (iconName) {
    for (const c of icnsCandidates(resources, iconName)) {
      if (isRegularFile(c)) return c
    }
  }
  try {
    const entries = readdirSync(resources).filter((e) => e.toLowerCase().endsWith('.icns'))
    const pick = pickBestIcnsEntry(entries)
    if (!pick) return null
    const path = join(resources, pick)
    return isRegularFile(path) ? path : null
  } catch {
    return null
  }
}
