import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HostActionToolReply } from '@superone/shared/environment'
import type { HarnessId } from '@superone/shared/session-types'
import { isTerminalCommandAllowed, validateTerminalCommandRule } from '@superone/shared/terminal-command-rules'
import type { TerminalTabsGate } from '@superone/runtime/session'
import type {
  TerminalCommandConfirm,
  TerminalCommandConfirmRequest,
  TerminalCommandDecision,
  TerminalRuleStore,
} from '@superone/runtime/terminal/command-gate'
import { addSessionTerminalCommandRule, isTerminalCommandAllowedForSession } from '@superone/runtime/terminal/session-rules'
import {
  executeTerminalTool,
  gateTerminalTabsCall,
  isTerminalToolName,
  type TerminalToolContext,
  type TerminalToolReply,
} from '@superone/runtime/terminal/tools'
import { namedOtherMember } from '@superone/runtime/mesh/target'
import { authorizeRoutedTerminalCommand, routedRunDecidedByHarness, type RoutedTerminalGate } from '@superone/runtime/terminal/routed'
import type { NodeDatabase } from '../db/database'
import { SESSION_ZONE_AGENT_DIR, sessionZoneDir } from '../session/session-zone-runner'
import type { NodeTerminalManager } from './manager'

/**
 * The `terminal_*` agent tools for sessions this node hosts
 * (docs/features/terminal-agent-tools.md): the shared handlers over this node's
 * PTYs, with the terminal prompt raised on the session's own permission path.
 */

const INLINE_SCROLLBACK_LIMIT = 32_000
const SCROLLBACK_PREVIEW_CHARS = 600

interface NodeTerminalSession {
  projectId: string
  cwd: string | null
  harnessId: string
  closed?: boolean
}

export interface NodeTerminalToolsDeps {
  terminals: NodeTerminalManager
  db: NodeDatabase
  syncRoot: string
  /** This node's environment id: a call naming another member is routed there, or refused without a route. */
  hostEnvironmentId: string
  /** Runs a call naming another mesh member on that member; null while the mesh is off. */
  routeToMember?: (input: { sessionId: string; toolName: string; args: unknown; signal?: AbortSignal }) => Promise<HostActionToolReply> | null
  /** Late-bound: the session runtime is created after the MCP server that serves these tools. */
  session: (sessionId: string) => NodeTerminalSession | null
  projectPath: (projectId: string) => string | null
  confirm: (sessionId: string, request: TerminalCommandConfirmRequest) => Promise<TerminalCommandDecision>
  /** A mesh member's name for the prompt about a command routed there. */
  memberName?: (environmentId: string) => string | undefined
}

export interface NodeTerminalTools {
  /** Run one `terminal_*` tool for a session of this node. */
  call(sessionId: string, toolName: string, args: unknown, signal?: AbortSignal): Promise<TerminalToolReply | HostActionToolReply>
  /** `SessionRuntime` gate for a `terminal_tabs` call a harness asked the host about. */
  gate: TerminalTabsGate
  /** `SessionRuntime` gate for the command a mesh member asks about for a routed `terminal_tabs`. */
  routedGate: RoutedTerminalGate
}

/** "Always allow in this project" rules in the node database; session rules stay in memory. */
export function createNodeTerminalRuleStore(db: NodeDatabase): TerminalRuleStore {
  const projectRules = (projectKey: string): string[] =>
    (db.prepare('SELECT pattern FROM terminal_command_rules WHERE project_key = ? ORDER BY created_at, pattern').all(projectKey) as Array<{ pattern: string }>)
      .map((row) => row.pattern)
  return {
    isPreapproved: (projectKey, sessionId, command) =>
      isTerminalCommandAllowedForSession(sessionId, command) || isTerminalCommandAllowed(projectRules(projectKey), command),
    remember: (scope, projectKey, sessionId, pattern) => {
      if (scope === 'session') return addSessionTerminalCommandRule(sessionId, pattern)
      // An invalid regex is refused rather than stored inert.
      if (!validateTerminalCommandRule(pattern).ok) return
      db.prepare('INSERT OR IGNORE INTO terminal_command_rules (project_key, pattern, created_at) VALUES (?, ?, ?)')
        .run(projectKey, pattern, new Date().toISOString())
    },
  }
}

function errorReply(text: string): TerminalToolReply {
  return { content: [{ type: 'text', text }], isError: true }
}

export function createNodeTerminalTools(deps: NodeTerminalToolsDeps): NodeTerminalTools {
  const terminals = { manager: deps.terminals.toolHost(), rules: createNodeTerminalRuleStore(deps.db) }

  const contextFor = (sessionId: string): Pick<TerminalToolContext, 'terminals' | 'session' | 'confirm'> | null => {
    const session = deps.session(sessionId)
    const projectPath = session && !session.closed ? deps.projectPath(session.projectId) : null
    if (!session || !projectPath) return null
    const confirm: TerminalCommandConfirm = (request) => deps.confirm(sessionId, request)
    return {
      terminals,
      session: { sessionId, projectPath, cwd: session.cwd || projectPath, harnessId: session.harnessId as HarnessId, hostEnvironmentIds: [deps.hostEnvironmentId], ...(deps.memberName ? { memberName: deps.memberName } : {}) },
      confirm,
    }
  }

  /** A large scrollback goes to the session's agent directory, which every harness sandbox can read. */
  const spillScrollback = (sessionId: string, payload: Record<string, unknown>): Record<string, unknown> => {
    const content = String(payload.scrollback ?? '')
    if (content.length <= INLINE_SCROLLBACK_LIMIT) return payload
    const { scrollback: _omitted, ...rest } = payload
    try {
      const dir = join(sessionZoneDir(deps.syncRoot, sessionId), SESSION_ZONE_AGENT_DIR)
      mkdirSync(dir, { recursive: true })
      const path = join(dir, `terminal-scrollback-${Date.now()}.txt`)
      writeFileSync(path, content)
      return { ...rest, spilled: true, path, bytes: content.length, preview: content.slice(0, SCROLLBACK_PREVIEW_CHARS) }
    } catch {
      return { ...rest, scrollback: content.slice(0, INLINE_SCROLLBACK_LIMIT), bytes: content.length, spilled: false }
    }
  }

  return {
    call: async (sessionId, toolName, args, signal) => {
      if (!isTerminalToolName(toolName)) return errorReply(`[Error] Unknown terminal tool ${toolName}.`)
      const routed = namedOtherMember(args, [deps.hostEnvironmentId])
        ? deps.routeToMember?.({ sessionId, toolName, args, ...(signal ? { signal } : {}) })
        : null
      if (routed) return routed
      const ctx = contextFor(sessionId)
      if (!ctx) return errorReply('[Error] No project is open for this session.')
      return executeTerminalTool(toolName, args, {
        ...ctx,
        ...(signal ? { signal } : {}),
        spillScrollback: (payload) => spillScrollback(sessionId, payload),
      })
    },
    gate: async ({ sessionId, args, signal, defaultToNo, decisionReason }) => {
      const ctx = contextFor(sessionId)
      // No project, no terminal: the executor answers with its own error.
      if (!ctx) return { status: 'allowed' }
      return gateTerminalTabsCall(ctx, args, { signal, defaultToNo, decisionReason })
    },
    routedGate: async ({ sessionId, member, subject, message, signal }) => {
      const ctx = contextFor(sessionId)
      if (!ctx) return { status: 'cancelled', reason: 'No project is open for this session.' }
      if (routedRunDecidedByHarness(ctx.session.harnessId, subject)) return { status: 'allowed' }
      return authorizeRoutedTerminalCommand({
        rules: ctx.terminals.rules,
        member,
        session: { sessionId, projectPath: ctx.session.projectPath, confirm: ctx.confirm },
        subject,
        message,
        signal,
      })
    },
  }
}
