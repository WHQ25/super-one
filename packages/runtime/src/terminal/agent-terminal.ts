import { basename } from 'node:path'
import type { TerminalAgentControl, TerminalListItem, TerminalStatus } from '@superone/shared/agent-types'
import type { TerminalControl } from './terminal-control'
import type { TerminalScreenCursor } from './terminal-screen'

/**
 * One PTY tab as the `terminal_*` agent tools see it
 * (docs/features/terminal-agent-tools.md). Each host backs it with its own PTY
 * runtime: the desktop's `TerminalSession`, the node's `NodeTerminalManager`.
 */
export interface AgentTerminal {
  readonly terminalId: string
  readonly cwd: string
  readonly title: string
  readonly status: TerminalStatus
  readonly cols: number
  readonly rows: number
  /** Session whose agent tool opened the tab; absent for a user tab. */
  readonly agentSessionId: string | undefined
  readonly control: TerminalControl
  readonly agentControl: TerminalAgentControl | null
  readonly altScreen: boolean
  readonly applicationCursor: boolean
  /** Last PTY output for idle detection; 0 until the process has printed anything. */
  readonly lastOutputAt: number
  /** Base name of the foreground process — the shell at a prompt, else the running command. */
  foregroundProcess(): string
  isAtShell(): boolean
  screenLines(): Promise<string[]>
  bufferTail(tail: number): Promise<{ lines: string[]; totalLines: number }>
  cursor(): TerminalScreenCursor
  input(data: string): void
  /** Input from an agent session: only while it controls the tab's foreground command. */
  agentInput(sessionId: string, data: string): boolean
  resize(cols: number, rows: number): void
}

export interface CreateAgentTerminalOptions {
  cwd: string
  projectPath?: string
  title?: string
  cols?: number
  rows?: number
  /** Session whose agent tool opened the tab. */
  agentSessionId?: string
}

/** What the tool handlers need from a host's terminal manager; kept narrow so tests pass a stub. */
export interface TerminalToolHost {
  create(opts: CreateAgentTerminalOptions): AgentTerminal
  get(terminalId: string): AgentTerminal | undefined
  listForProject(projectPath: string, sessionCwd?: string): TerminalListItem[]
  kill(terminalId: string): void
}

/** Login shells report as `-zsh`; a PTY may give a path or a bare name. */
export function processBaseName(name: string): string {
  return basename(name).replace(/^-/, '')
}

/**
 * Every tab a host would show for this folder: the project root, the session
 * checkout (a worktree may sit beside the project), and anything nested under
 * the project path.
 */
export function terminalMatchesProject(cwd: string, projectPath: string, sessionCwd?: string): boolean {
  if (cwd === projectPath || (sessionCwd !== undefined && cwd === sessionCwd)) return true
  const root = projectPath.endsWith('/') ? projectPath : `${projectPath}/`
  return cwd.startsWith(root)
}
