/**
 * The widget templates a bot works with (docs/features/bots.md §Widget
 * templates). It saves into its own home only. It reads, without being able
 * to change them, the templates of the project it works in when that is one
 * of its own, and those of the computer it runs on: the user's library for a
 * bot on this machine, nothing of this desktop for a bot on another computer
 * or in a sandbox.
 *
 * A bot on a node has its home, and its projects, there. Each call copies
 * what it needs from the node into a folder of that call alone and writes a
 * saved template back.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { OwnTemplates } from '../generative-ui/mcp-server'
import { isValidTemplateId, projectTemplateDir } from '../generative-ui/template-store'
import type { BotRow } from '../db/db-bots'
import { superoneHome } from '../superone-home'
import { localBotOf, nodeSessionBot } from './bot-caller'
import { isBotCheckoutPath } from './bot-checkouts'
import { botNodeId, nodeSessionProject, resolveBotNode } from './bot-node'

/** Where templates are in a home or a project on a node. */
const NODE_TEMPLATES = '.superone/widget'
/** The code first: a save cut short between the two leaves old metadata over new code, never the reverse. */
const TEMPLATE_FILES = ['widget.html', 'template.json'] as const
/** A node's folders are the bot's to fill: no more than this is copied here for one call. */
const MAX_TEMPLATES = 200
const MAX_FILE_CHARS = 1024 * 1024

/**
 * The templates of the bot whose session is calling; null for anyone else's
 * session, which uses the user's. `workingDir` is the folder the session
 * works in on this machine. `only` names the one template the call needs
 * when it needs one. Throws when a node cannot say whose session it is.
 */
export async function botOwnTemplates(sessionId: string, connectionId: string | undefined, workingDir: string | undefined, only?: string): Promise<OwnTemplates | null> {
  if (!connectionId || connectionId === 'local') {
    const bot = localBotOf(sessionId)
    if (!bot?.homePath) return null
    return localTemplates(bot, workingDir)
  }
  const bot = await nodeSessionBot(connectionId, sessionId)
  return bot ? nodeTemplates(bot, sessionId, connectionId, only) : null
}

function localTemplates(bot: BotRow, workingDir?: string): OwnTemplates {
  // A project is read only when the user gave it to this bot: one of its checkouts, or the repository itself.
  const granted = workingDir !== undefined
    && (isBotCheckoutPath(bot, workingDir) || !!bot.spec?.projects?.some((project) => resolve(project.path) === resolve(workingDir)))
  return {
    roots: {
      project: bot.homePath!,
      readOnly: [...(granted ? [{ scope: 'project' as const, root: workingDir }] : []), { scope: 'user' as const, root: superoneHome() }],
    },
  }
}

export async function botPostTemplates(
  bot: BotRow,
  environmentId: string,
  sessionId: string | undefined,
  workingDir: string | undefined,
  only: string,
): Promise<OwnTemplates> {
  if ((botNodeId(bot) ?? 'local') !== environmentId) throw new Error('Bot template environment changed.')
  if (environmentId !== 'local') return readNodeTemplates(bot, sessionId, environmentId, only)
  if (!bot.homePath) throw new Error('Bot template folder unavailable.')
  return localTemplates(bot, workingDir)
}

async function nodeTemplates(bot: BotRow, sessionId: string, connectionId: string, only: string | undefined): Promise<OwnTemplates> {
  // A session the bot left on a computer it moved away from: its home, and its templates, went with it.
  if (!botNodeId(bot)) throw new Error(`${bot.name} no longer runs on this computer, so its widget templates are not here. Write the widget with widget_code instead.`)
  const { getEnvironmentHost } = await import('../environment/environment-host')
  return readNodeTemplates(bot, sessionId, getEnvironmentHost().environmentIdOf(connectionId) ?? undefined, only)
}

async function readNodeTemplates(bot: BotRow, sessionId: string | undefined, environmentId: string | undefined, only?: string): Promise<OwnTemplates> {
  const node = await resolveBotNode(bot, environmentId)
  const file = (projectId: string, id: string, name: string) => ({ environmentId: node.environmentId, projectId, relativePath: `${NODE_TEMPLATES}/${id}/${name}` })

  /** Copy a node project's templates into a folder here, laid out as the store reads a project. */
  const copy = async (projectId: string, into: string): Promise<void> => {
    let ids: string[]
    if (only !== undefined) {
      ids = isValidTemplateId(only) ? [only] : []
    } else {
      const entries = await node.p.listDir(node.env.connectionId, { environmentId: node.environmentId, projectId, relativePath: NODE_TEMPLATES })
      ids = entries.filter((entry) => entry.type === 'directory' && isValidTemplateId(entry.name)).map((entry) => entry.name).slice(0, MAX_TEMPLATES)
    }
    for (const id of ids) {
      // A template the node cannot hand over whole is one that is not there.
      const texts = await Promise.all(TEMPLATE_FILES.map((name) => node.p.readFile(node.env.connectionId, file(projectId, id, name)))).catch(() => null)
      if (!texts || texts.some((text) => text.length > MAX_FILE_CHARS)) continue
      const dir = projectTemplateDir(into, id)
      mkdirSync(dir, { recursive: true })
      TEMPLATE_FILES.forEach((name, index) => writeFileSync(join(dir, name), texts[index]!))
    }
  }

  // A folder of this call alone: nothing here outlives it, so nothing here can go stale or reach another bot.
  const scratch = mkdtempSync(join(tmpdir(), 'superone-bot-widgets-'))
  const own = join(scratch, 'own')
  const project = join(scratch, 'project')
  try {
    await copy(node.home.projectId, own)
    // On its node a bot's session runs in its home or in a repository of its own: that one is read as well.
    const worksIn = sessionId && await nodeSessionProject(node.environmentId, sessionId)
    if (worksIn && worksIn !== node.home.projectId) await copy(worksIn, project)
  } catch (err) {
    rmSync(scratch, { recursive: true, force: true })
    throw err
  }

  return {
    // The computer it runs on keeps no library this desktop reads, and this desktop's is the user's.
    roots: { project: own, readOnly: [{ scope: 'project', root: project }] },
    async saved(id) {
      for (const name of TEMPLATE_FILES) {
        await node.p.writeFile(node.env.connectionId, { ...file(node.home.projectId, id, name), content: readFileSync(join(projectTemplateDir(own, id), name), 'utf8') })
      }
    },
    done: () => rmSync(scratch, { recursive: true, force: true }),
  }
}
