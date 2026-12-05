import { statSync } from 'node:fs'
import { win32 } from 'node:path'

export interface DefaultShellOptions {
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
  isFile?: (path: string) => boolean
}

function defaultIsFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function findWindowsExecutable(
  name: string,
  env: Record<string, string | undefined>,
  isFile: (path: string) => boolean,
): string | null {
  const pathEnv = env.PATH ?? env.Path ?? ''
  for (const rawDir of pathEnv.split(';')) {
    const dir = rawDir.trim().replace(/^"+|"+$/g, '')
    if (!dir) continue
    const candidate = win32.join(dir, name)
    if (isFile(candidate)) return candidate
  }
  return null
}

export function defaultShell(opts: DefaultShellOptions = {}): string {
  const platform = opts.platform ?? process.platform
  const env = opts.env ?? process.env
  if (platform === 'win32') {
    const isFile = opts.isFile ?? defaultIsFile
    const onPath = findWindowsExecutable('pwsh.exe', env, isFile)
    if (onPath) return onPath
    const programFiles = env.ProgramFiles ?? env.ProgramW6432 ?? 'C:\\Program Files'
    const standardPwsh = win32.join(programFiles, 'PowerShell', '7', 'pwsh.exe')
    if (isFile(standardPwsh)) return standardPwsh
    return 'powershell.exe'
  }
  return env.SHELL || '/bin/bash'
}
