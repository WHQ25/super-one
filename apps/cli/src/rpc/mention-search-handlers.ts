import { isAbsolute, resolve as pathResolve } from 'node:path'
import { OPERATION_SCOPES } from '@superone/shared/environment'
import { availableMentionCapabilityIds } from '@superone/shared/mention-capabilities'
import { AsyncCoalescer } from '@superone/runtime/async-coalescer'
import { createMentionSearchIndex, discoverAllAgents, type MentionSearchIndex, type WorkspaceFileEntry } from '@superone/runtime/fs'
import { asRecord, mapThrown, requireScopes } from '@superone/runtime/server/rpc-helpers'
import type { RpcContext, RpcResult } from './handlers'

/** Methods this module serves. */
export const MENTION_SEARCH_RPC_METHODS: ReadonlySet<string> = new Set(['workspace.searchMentions'])

const RESULT_LIMIT = 20
/** Same inventory bounds and lifetime the desktop uses for a remote project's `@` search. */
const INVENTORY_MAX_DEPTH = 10
const INVENTORY_MAX_FILES = 20_000
const INVENTORY_TTL_MS = 45_000

type Inventory = { entries: WorkspaceFileEntry[]; index?: MentionSearchIndex }
const inventories = new WeakMap<object, AsyncCoalescer<Inventory>>()

function inventoryCache(ctx: RpcContext): AsyncCoalescer<Inventory> {
  let cache = inventories.get(ctx.workspaceFs)
  if (!cache) inventories.set(ctx.workspaceFs, cache = new AsyncCoalescer<Inventory>(INVENTORY_TTL_MS))
  return cache
}

const optionalText = (p: Record<string, unknown>, key: string): string | undefined =>
  typeof p[key] === 'string' && p[key] ? (p[key] as string) : undefined

/**
 * The checkout an `@` search reads: the asking session's, else the worktree a
 * draft picked, else the project root. A checkout that is not this project's
 * is refused rather than read.
 */
async function mentionCwd(ctx: RpcContext, projectId: string, projectPath: string, p: Record<string, unknown>): Promise<string> {
  const sessionId = optionalText(p, 'sessionId')
  const session = sessionId ? ctx.sessions.get(sessionId) : null
  const requested = session?.projectId === projectId ? session.cwd : optionalText(p, 'worktreePath')
  if (!requested || pathResolve(requested) === pathResolve(projectPath)) return projectPath
  if (!isAbsolute(requested) || !await ctx.workspaceGit.isAllowedSessionCwd(projectId, requested)) {
    throw Object.assign(new Error('cwd is not a checkout of this project'), { code: 'invalid_argument' })
  }
  return pathResolve(requested)
}

/**
 * `@` candidates for a phone composer on this node: files and folders of the
 * asking checkout plus its agents, ranked by the shared mention index. The
 * reply has the desktop's shape. A headless node has no installed or mini
 * apps and no agent profiles to offer.
 */
async function searchMentions(payload: unknown, ctx: RpcContext): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, OPERATION_SCOPES.readWorkspace)
  if (denied) return denied
  const p = asRecord(payload)
  const projectId = String(p.projectId ?? '')
  const project = ctx.projects.get(projectId)
  if (!project) return { error: { code: 'not_found', message: 'project not found' } }
  try {
    const cwd = await mentionCwd(ctx, projectId, project.path, p)
    const scopeDir = typeof p.scopeDir === 'string' ? p.scopeDir.replace(/\\/g, '/').replace(/\/+$/, '') : undefined
    const fs = cwd === project.path ? ctx.workspaceFs : ctx.workspaceFs.atRoot(projectId, cwd)
    const inventory = await inventoryCache(ctx).get(`${projectId}\0${cwd}\0${scopeDir ?? ''}`, async () => ({
      entries: fs.listFiles(projectId, { ...(scopeDir ? { relativePath: scopeDir } : {}), maxDepth: INVENTORY_MAX_DEPTH, maxFiles: INVENTORY_MAX_FILES }),
    }), { cacheIf: (value) => value.entries.length > 0 })
    // Built once per cached inventory; every keystroke reuses it.
    const index = inventory.index ??= createMentionSearchIndex(inventory.entries, scopeDir)
    const agents = discoverAllAgents(cwd).map((agent) => ({ name: agent.name, model: agent.model ?? '' }))
    const gitMention = await ctx.workspaceGit.mentionCapabilities(projectId, cwd).catch(() => undefined)
    return { result: {
      items: index.search(typeof p.query === 'string' ? p.query : '', agents, RESULT_LIMIT),
      capabilityIds: availableMentionCapabilityIds({}, process.platform),
      ...(gitMention ? { gitMention } : {}),
      cwd,
      appliedOptions: { scopeDir: scopeDir !== undefined, additionalDirs: false, iconsById: p.iconsById === true },
    } }
  } catch (err) {
    return mapThrown(err)
  }
}

/** Mention search for this node; null hands the method on. */
export function dispatchMentionSearchRpc(method: string, payload: unknown, ctx: RpcContext): Promise<RpcResult> | null {
  return method === 'workspace.searchMentions' ? searchMentions(payload, ctx) : null
}
