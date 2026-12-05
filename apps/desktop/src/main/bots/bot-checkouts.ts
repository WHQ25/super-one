/**
 * A bot's own checkouts (docs/features/bots.md §This machine). Project work
 * runs in a worktree at `BOT_HOME/projects/<repository>/<epoch>-<hash>` on a
 * branch `bot/<slug>/<topic>` — never in the user's checkout or
 * `~/.worktrees`, and only for repositories listed on the bot's definition.
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { botRepositoryKey, botSlug, uniqueSlug, type BotProject, type BotSpec } from '@superone/shared/bot'
import { normalizeGitRemoteUrl } from '@superone/shared/git-remote-url'
import { botProjectsDir } from '@superone/runtime/fs/bot-home'
import { removeWorktree, worktreeGit } from '@superone/runtime/git/worktree-ops'
import type { BotRow } from '../db/db-bots'
import { activateWorktree } from '../git/worktree-ops'

export interface BotCheckout {
  /** The repository on the bot's list. */
  project: BotProject
  /** `BOT_HOME/projects/<key>/<checkout>` */
  path: string
  branch: string
}

function isInside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path))
  return !!rel && !rel.startsWith('..') && !rel.includes(`..${sep}`) && !rel.startsWith(sep)
}

/** The bot's repository that a path names: the user's checkout path, or the remote. */
export function botProjectFor(bot: BotRow, target: string): BotProject | null {
  const projects = bot.spec?.projects ?? []
  const asPath = resolve(target)
  const remote = normalizeGitRemoteUrl(target)
  return projects.find((project) => resolve(project.path) === asPath || isInside(project.path, asPath))
    ?? (remote ? projects.find((project) => normalizeGitRemoteUrl(project.remote) === remote) : undefined)
    ?? null
}

/** Where a repository's checkouts of this bot live. */
export function botCheckoutRoot(bot: BotRow, project: BotProject): string {
  return join(botProjectsDir(bot.homePath!), botRepositoryKey(project.remote))
}

const BRANCH_TOPIC_MAX = 40

/** A branch name git accepts: `bot/<slug>/<topic>`. */
export function botBranchName(bot: BotRow, topic: string): string {
  return `bot/${bot.slug}/${botSlug(topic, 'work').slice(0, BRANCH_TOPIC_MAX)}`
}

/**
 * `botBranchName`, or the same with `-2`, `-3`, … when the repository already
 * has that branch. Two tasks of the same name (or two titles with no ASCII
 * words) each get a branch of their own, so a new checkout never replaces an
 * existing one or moves its branch.
 */
async function freeBotBranchName(bot: BotRow, repoPath: string, topic: string): Promise<string> {
  const refs = await worktreeGit().read(repoPath, ['for-each-ref', '--format=%(refname:short)', `refs/heads/bot/${bot.slug}/`])
  const taken = new Set(refs.split('\n').map((line) => line.trim()).filter(Boolean))
  const prefix = `bot/${bot.slug}/`
  const topicSlug = uniqueSlug(botBranchName(bot, topic).slice(prefix.length), (candidate) => taken.has(`${prefix}${candidate}`), BRANCH_TOPIC_MAX)
  return `${prefix}${topicSlug}`
}

/**
 * A new checkout of one of the bot's repositories on its own branch. Refused
 * for a repository that is not on the bot's list.
 */
async function resolveMainBotProject(target: string): Promise<BotProject | null> {
  const asPath = resolve(target)
  if (!existsSync(asPath)) return null
  const cwd = statSync(asPath).isDirectory() ? asPath : dirname(asPath)
  const git = worktreeGit()
  let topLevel: string
  try {
    topLevel = (await git.read(cwd, ['rev-parse', '--show-toplevel'])).trim()
  } catch {
    return null
  }
  if (!topLevel) return null
  const repoPath = resolve(topLevel)
  let remote = repoPath
  try {
    const origin = (await git.read(repoPath, ['remote', 'get-url', 'origin'])).trim()
    if (origin) remote = origin
  } catch {
    // no origin remote: identify the repository by its local path
  }
  return { remote, path: repoPath }
}

export async function createBotCheckout(bot: BotRow, input: { target: string; topic: string; baseBranch?: string }): Promise<BotCheckout> {
  if (!bot.homePath) throw new Error(`Bot not found: ${bot.id}`)
  const listed = botProjectFor(bot, input.target)
  const project = listed ?? (bot.isMain ? await resolveMainBotProject(input.target) : null)
  if (!project) {
    throw bot.isMain
      ? Object.assign(new Error(`${input.target} is not a git repository on this machine.`), { code: 'failed_precondition' })
      : Object.assign(new Error(`${input.target} is not one of this bot's repositories. Ask the user to add it to the bot.`), { code: 'forbidden' })
  }
  if (!existsSync(project.path)) throw Object.assign(new Error(`The repository is not at ${project.path} on this machine.`), { code: 'failed_precondition' })
  const branch = await freeBotBranchName(bot, project.path, input.topic)
  const created = await activateWorktree(project.path, {
    baseBranch: input.baseBranch?.trim() || 'HEAD',
    mode: 'branch',
    branchName: branch,
    root: botCheckoutRoot(bot, project),
  })
  return { project, path: created.path, branch: created.recordedBranch ?? branch }
}

/** True when `path` is inside one of the bot's checkouts (or its checkout root). */
export function isBotCheckoutPath(bot: BotRow, path: string): boolean {
  return !!bot.homePath && isInside(botProjectsDir(bot.homePath), path)
}

/** Remove one of the bot's checkouts; its branch is kept so pushed work is not lost. */
export async function removeBotCheckout(bot: BotRow, path: string): Promise<void> {
  if (!isBotCheckoutPath(bot, path)) throw Object.assign(new Error('Not one of this bot\'s checkouts.'), { code: 'forbidden' })
  await removeWorktree(worktreeGit(), path)
}

/**
 * A bot's home was deleted with its checkouts: drop their worktree
 * registrations from its repositories. Its branches are kept.
 */
export async function pruneBotCheckouts(spec: Pick<BotSpec, 'projects'>): Promise<void> {
  for (const project of spec.projects ?? []) {
    if (!existsSync(project.path)) continue
    await worktreeGit().write(project.path, ['worktree', 'prune']).catch(() => {})
  }
}

/** Every checkout folder under `BOT_HOME/projects`, for the Bots page and storage. */
export function listBotCheckoutPaths(bot: BotRow): string[] {
  if (!bot.homePath) return []
  const root = botProjectsDir(bot.homePath)
  const out: string[] = []
  for (const repo of safeDirs(root)) for (const checkout of safeDirs(join(root, repo))) out.push(join(root, repo, checkout))
  return out
}

function safeDirs(path: string): string[] {
  try {
    return readdirSync(path).filter((name) => !name.startsWith('.') && statSync(join(path, name)).isDirectory()).sort()
  } catch {
    return []
  }
}
