import type { AgentEvent } from '@superone/shared/agent-types'
import type { HarnessId } from '@superone/shared/session-types'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { focusTabCall } from '@superone/shared/layout-control'
import {
  resolveTerminalCommandSubject,
  terminalAct,
  terminalSnapshot,
  terminalTabs,
  terminalWaitFor,
  type TerminalActArgs,
  type TerminalAction,
  type TerminalSnapshotArgs,
  type TerminalTabsArgs,
  type TerminalToolContext,
  type TerminalToolDeps,
  type TerminalToolReply,
  type TerminalWaitForArgs,
} from '@superone/runtime/terminal/tools'
import type { TerminalToolHost } from '@superone/runtime/terminal/agent-terminal'
import { spillLargeBrowserField } from './browser-mcp-artifacts'
import { terminalCommandConfirmFor, type TerminalRuleStore } from './terminal-command-gate'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'
import { openedTabNoteFor } from './layout-control-tools'
import { localHostEnvironmentIds } from '../environment/session-identity'

/**
 * Desktop binding of the shared `terminal_*` handlers
 * (`@superone/runtime/terminal/tools`): local sessions drive this desktop's PTY
 * tabs. A session on a remote node runs the same handlers on that node.
 */

export { resolveTerminalCommandSubject }
export type {
  TerminalActArgs,
  TerminalAction,
  TerminalRuleStore,
  TerminalSnapshotArgs,
  TerminalTabsArgs,
  TerminalToolDeps,
  TerminalToolHost,
  TerminalWaitForArgs,
}

function errorResult(text: string): TerminalToolReply {
  return { content: [{ type: 'text', text }], isError: true }
}

function resolveContext(deps: BuiltInSuperoneToolDeps):
  | { ok: true; ctx: TerminalToolContext }
  | { ok: false; error: TerminalToolReply } {
  const terminals = deps.terminals
  if (!terminals) return { ok: false, error: errorResult('[Error] Terminal tools are unavailable in this host.') }
  const session = deps.sessionHost?.getSession(deps.sessionId) as (ReturnType<NonNullable<typeof deps.sessionHost>['getSession']> & { harnessId?: HarnessId }) | null
  if (!session?.projectPath || !session.emitHostEvent) {
    return { ok: false, error: errorResult('[Error] No project is open for this session.') }
  }
  // A node session runs these tools on its own node; this desktop holds no PTY for it.
  if (parseRemoteProjectKey(session.projectPath)) {
    return { ok: false, error: errorResult('[Error] This session runs on a remote node; its terminal tools run there, not on this desktop.') }
  }
  const emitHostEvent = session.emitHostEvent.bind(session) as (event: AgentEvent) => void
  return {
    ok: true,
    ctx: {
      terminals,
      session: {
        sessionId: deps.sessionId,
        projectPath: session.projectPath,
        cwd: session.cwd || session.projectPath,
        harnessId: session.harnessId,
        hostEnvironmentIds: localHostEnvironmentIds(),
      },
      confirm: terminalCommandConfirmFor(emitHostEvent),
      signal: deps.signal,
      openedTabNote: (terminalId) => openedTabNoteFor(deps.sessionId, { pip: false, bringForward: focusTabCall(terminalId) }),
      spillScrollback: (payload) => spillLargeBrowserField(deps.sessionId, payload, 'scrollback', 'txt'),
    },
  }
}

export async function terminalTabsHandler(args: TerminalTabsArgs, deps: BuiltInSuperoneToolDeps) {
  const resolved = resolveContext(deps)
  return resolved.ok ? terminalTabs(args, resolved.ctx) : resolved.error
}

export async function terminalSnapshotHandler(args: TerminalSnapshotArgs, deps: BuiltInSuperoneToolDeps) {
  const resolved = resolveContext(deps)
  return resolved.ok ? terminalSnapshot(args, resolved.ctx) : resolved.error
}

export async function terminalActHandler(args: TerminalActArgs, deps: BuiltInSuperoneToolDeps) {
  const resolved = resolveContext(deps)
  return resolved.ok ? terminalAct(args, resolved.ctx) : resolved.error
}

export async function terminalWaitForHandler(args: TerminalWaitForArgs, deps: BuiltInSuperoneToolDeps) {
  const resolved = resolveContext(deps)
  return resolved.ok ? terminalWaitFor(args, resolved.ctx) : resolved.error
}
