import { homedir } from 'node:os'
import type { BotRole } from '@superone/shared/bot'

export interface ResolveDesktopTerminalCwdInput {
  projectPath: string
  sessionId?: string
  cwd?: string
  getSession: (id: string) => { cwd: string } | null | undefined
  getBotOwner?: (sessionId: string, projectPath?: string) => { role: BotRole } | null
  homeDir?: () => string
}

export function resolveDesktopTerminalCwd(input: ResolveDesktopTerminalCwdInput): string {
  const home = input.homeDir ?? homedir
  if (input.cwd === '~') return home()
  const owner = input.getBotOwner?.(input.sessionId ?? '', input.projectPath)
  if (owner && owner.role !== 'work') return home()
  if (input.sessionId) {
    const session = input.getSession(input.sessionId)
    if (session) return session.cwd
  }
  return input.projectPath
}
