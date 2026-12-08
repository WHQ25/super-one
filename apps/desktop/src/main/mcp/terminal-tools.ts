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
import { namedOtherMember } from '@superone/runtime/mesh/target'
import { meshStatus } from '@superone/runtime/mesh/store'
import { meshActiveDomain } from '../node-host/mesh-domain-ref'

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

/**
 * Run one tool for this desktop's session: here, or on the mesh member its
 * `environmentId` names while this desktop is in a mesh.
 */
async function runFor<A extends object>(
  tool: string,
  args: A,
  deps: BuiltInSuperoneToolDeps,
  local: (args: A, ctx: TerminalToolContext) => Promise<TerminalToolReply>,
) {
  const resolved = resolveContext(deps)
  if (!resolved.ok) return resolved.error
  const member = meshActiveDomain() ? namedOtherMember(args, resolved.ctx.session.hostEnvironmentIds) : null
  if (!member) return local(args, resolved.ctx)
  const [{ runTerminalOnMember }, { repoIdentityOf }, { authorizeRoutedTerminal }] = await Promise.all([
    import('./mesh-terminal-route'),
    import('../node-host/desktop-projects-port'),
    import('./terminal-command-gate'),
  ])
  const session = deps.sessionHost?.getSession(deps.sessionId) as { getCurrentPermissionMode?: () => string; emitHostEvent: (event: AgentEvent) => void }
  const domain = meshActiveDomain()
  const memberName = domain ? meshStatus(domain.nodeHome).members?.find((row) => row.environmentId === member)?.name : undefined
  return runTerminalOnMember({
    member,
    ...(memberName ? { memberName } : {}),
    tool,
    args,
    sessionId: deps.sessionId,
    repoIdentity: repoIdentityOf(resolved.ctx.session.projectPath),
    authorize: (subject, message) => authorizeRoutedTerminal({
      sessionId: deps.sessionId,
      projectPath: resolved.ctx.session.projectPath,
      ...(resolved.ctx.session.harnessId ? { harnessId: resolved.ctx.session.harnessId } : {}),
      ...(session.getCurrentPermissionMode ? { permissionMode: session.getCurrentPermissionMode() } : {}),
      emitHostEvent: (event) => session.emitHostEvent(event),
    }, { member, subject, message, ...(deps.signal ? { signal: deps.signal } : {}) }),
    confirm: resolved.ctx.confirm,
    signal: deps.signal,
  })
}

export function terminalTabsHandler(args: TerminalTabsArgs, deps: BuiltInSuperoneToolDeps) {
  return runFor('terminal_tabs', args, deps, terminalTabs)
}

export function terminalSnapshotHandler(args: TerminalSnapshotArgs, deps: BuiltInSuperoneToolDeps) {
  return runFor('terminal_snapshot', args, deps, terminalSnapshot)
}

export function terminalActHandler(args: TerminalActArgs, deps: BuiltInSuperoneToolDeps) {
  return runFor('terminal_act', args, deps, terminalAct)
}

export function terminalWaitForHandler(args: TerminalWaitForArgs, deps: BuiltInSuperoneToolDeps) {
  return runFor('terminal_wait_for', args, deps, terminalWaitFor)
}
