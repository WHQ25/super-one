import type { SessionAgentLaunchConfig, SessionAgentProfile } from '@superone/shared/agent-types'
import { normalizeSessionHarnessId, type NodeAgentSettings } from '@superone/shared/environment'
import type { SessionProviderStore } from '@superone/runtime/session'
import type {
  CollaborationGrantRow,
  CollaborationStore,
  CollaborationWakeQueue,
} from '@superone/runtime/collaboration'
import type { NodeDatabase } from '../db/database'
import type { ProviderStore } from '../provider/provider-store'
import type { WorkspaceGitService } from '@superone/runtime/workspace/git-service'
import type { ProjectRegistry } from '../workspace/project-registry'
import type { EventLog } from './event-log'
import type { HarnessManager } from './harness-manager'
import type { SessionRuntime } from './session-runtime'

export interface CollaborationDeps {
  db: NodeDatabase
  events: EventLog
  environmentId: string
  sessions: SessionRuntime
  harnesses: HarnessManager
  providers: ProviderStore
  projects: ProjectRegistry
  workspaceGit: WorkspaceGitService
  /** Session-layer provider profiles (feeds multi-profile listProfiles). */
  acpModels?: import('../provider/resolve-service').ModelOptionWire[]
  /**
   * Live Claude/Codex catalogs from the last discovery. Absent or empty keeps
   * the offline slug table. The remote launch picker reads these.
   */
  liveHarnessModels?: Partial<Record<string, import('../provider/resolve-service').ModelOptionWire[]>>
  sessionProviders?: SessionProviderStore
  experimentalClaudeOpenAiChatEnabled?: () => boolean
  defaultLaunchPreapprovalEnabled?: () => boolean
  /**
   * This node's harness defaults (`config.json` agent block). Claude's sandbox
   * is copied onto the catalog so a remote spawn can inherit it. Desktop nodes
   * serve their own profiles and leave this unset.
   */
  agentSettings?: () => NodeAgentSettings
  /** A session's unread mail changed (`collaboration_mailbox_changed` on the session list). */
  onMailboxChanged?: (sessionId: string) => void
}

/** What every node collaboration operation works against. */
export interface CollaborationContext {
  deps: CollaborationDeps
  store: CollaborationStore
  wakes: CollaborationWakeQueue
  listProfiles(): SessionAgentProfile[]
}

/** Node launches may pin an existing checkout that the desktop never sends. */
export type NodeLaunchConfig = SessionAgentLaunchConfig & { worktreePath?: string; projectId?: string; followsDefaults?: boolean }

/**
 * Accept a bare harness id (`claude`) as well as a provider row id
 * (`claude-base`). The bare form used to be listed as its own profile; it no
 * longer is (desktop never listed it, and it duplicated every agent in the
 * @-mention popup), but grants written before this — and any tool call that
 * still passes it — must keep resolving.
 */
export function resolveProfile(
  profiles: Map<string, SessionAgentProfile>,
  agentId: string,
): SessionAgentProfile | undefined {
  const direct = profiles.get(agentId)
  if (direct) return direct
  const wire = normalizeSessionHarnessId(agentId)
  return wire ? profiles.get(`${wire}-base`) : undefined
}

export function initiatorTitleOf(ctx: CollaborationContext, grant: CollaborationGrantRow): string {
  return ctx.deps.sessions.get(grant.parent_session_id)?.title?.trim() || grant.parent_session_id.slice(0, 8)
}
