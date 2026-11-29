import { spawn } from 'node:child_process'

export interface ProcessResult {
  code: number
  stdout: string
  stderr: string
}

/** Runs a backend CLI with an argument vector (never a shell), optional stdin and a deadline. */
export type ProcessRunner = (command: string, args: readonly string[], opts?: { input?: string; timeoutMs?: number }) => Promise<ProcessResult>

const DEFAULT_TIMEOUT_MS = 60_000
const OUTPUT_CAP = 256 * 1024

export const spawnProcess: ProcessRunner = (command, args, opts = {}) => new Promise((resolve) => {
  let stdout = ''
  let stderr = ''
  let settled = false
  const done = (result: ProcessResult) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    resolve(result)
  }
  const child = spawn(command, [...args], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env })
  const timer = setTimeout(() => {
    child.kill('SIGKILL')
    done({ code: 124, stdout, stderr: `${stderr}\n${command} timed out` })
  }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  child.stdout.on('data', (chunk: Buffer) => { if (stdout.length < OUTPUT_CAP) stdout += String(chunk) })
  child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < OUTPUT_CAP) stderr += String(chunk) })
  // A missing CLI is "not installed", not a crash.
  child.on('error', (err) => done({ code: 127, stdout, stderr: err.message }))
  child.on('close', (code) => done({ code: code ?? 1, stdout, stderr }))
  child.stdin.on('error', () => {})
  child.stdin.end(opts.input ?? '')
})
