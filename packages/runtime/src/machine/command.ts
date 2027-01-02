import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { platform } from 'node:os'
import { delimiter, join } from 'node:path'

const COMMAND_TIMEOUT_MS = 5_000

/** Combined stdout + stderr of a successful run, or null when it failed. */
export type RunCommand = (file: string, args: string[]) => Promise<string | null>

export const runCommand: RunCommand = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: COMMAND_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve(err ? null : `${stdout}\n${stderr}`),
    )
  })

/** Trimmed, non-empty lines of a command's output. */
export function lines(output: string | null): string[] {
  return (output ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}

/** Absolute path of `name` on PATH, or null. Avoids spawning tools that are absent. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const exts = platform() === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : ['']
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const candidate = join(dir, name + ext)
      try {
        accessSync(candidate, constants.X_OK)
        return candidate
      } catch {
        /* keep looking */
      }
    }
  }
  return null
}
