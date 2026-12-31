import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/bot-reach-args', getVersion: () => '0.0.0-test' }, BrowserWindow: vi.fn() }))
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({}))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS } from '@superone/shared/environment/host-action-superone-descriptors'
import { BUILT_IN_SUPERONE_TOOL_DEFS } from '../mcp/superone-mcp-builtin-defs'
import { OWN_FILE_ARGS } from './bot-desktop-reach'

/**
 * Arguments that look like a path or an address and need no rule here, each
 * with why: a bot on another computer cannot use it to open a file of this
 * desktop, or the tool it ends in asks for itself.
 */
const NEEDS_NO_RULE: Record<string, string> = {
  'session_collab_request.launches[].config.cwd': 'collaboration runs on the node that hosts the session',
  'session_suggest_task.cwd': 'runs on the node that hosts the session; its card launches there',
  'automation_apply.agentConfig.worktree.path': 'automations run on the node that hosts the session and never reach this desktop',
  'webhook_apply.path': 'project-relative webhook handler directory resolved inside the session host checkout',
  'terminal_tabs.cwd': 'terminals are the node\'s own',
  'bot_apply.projects[].path': 'bot tools are the main bot\'s, which runs on this desktop',
  'bot_home_post.artifacts[].path': 'durable artifact metadata tagged with its source environmentId, never opens a desktop file from another computer',
  'bot_home_post.artifacts[].url': 'durable artifact metadata link shown in Home, never opens a desktop file from another computer',
  'bot_request_secret.helpUrl': 'must be an https:// reference link shown in the secret prompt, never opens a file of this desktop',
  'layout_act.path': 'resolves on the computer the calling session runs on',
  'browser_tabs.url': 'the navigation asks for itself, as browser_navigate',
  'browser_tabs.path': 'the path of a localhost address, not of a file',
  'browser_tabs.profile': 'a browser profile, granted per bot',
  'browser_network.profile': 'a browser profile, granted per bot',
  'browser_network.url': 'a download asks for itself, as browser_download; for wait and mock it is a pattern of requests',
  'browser_network.urls': 'whose cookies to list, in the profile the bot browses with',
  'browser_network.filename': 'a download lands in the calling session\'s own files for any session on a node',
  'browser_network.dir': 'a download lands in the calling session\'s own files for any session on a node',
  'browser_act.actions[].files': 'the upload asks for itself, as browser_upload_file',
  'computer_act.actions[].path': 'a menu path; and no bot on another computer operates this one',
}

const PATH_LIKE = /(path|paths|dir|directory|file|files|filename|cwd|url|urls)$/i

type Schema = { properties?: Record<string, Schema>; items?: Schema; oneOf?: Schema[]; anyOf?: Schema[] }

function pathLike(schema: Schema | undefined, at: string, found: string[]): string[] {
  if (!schema || typeof schema !== 'object') return found
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    const here = at ? `${at}.${key}` : key
    if (PATH_LIKE.test(key)) found.push(here)
    pathLike(prop, here, found)
    pathLike(prop.items, `${here}[]`, found)
  }
  for (const alternative of [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])]) pathLike(alternative, at, found)
  return found
}

describe('tool arguments that name a file of this desktop', () => {
  it('each have a rule for a bot on another computer, or say why they need none', () => {
    const tools = new Map<string, Schema>()
    for (const tool of [...BUILT_IN_SUPERONE_TOOL_DEFS, ...HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS]) tools.set(tool.name, tool.inputSchema as Schema)
    // The tools a node can name are among these; the list is not empty by a broken import.
    expect(tools.size).toBeGreaterThan(60)

    const unruled: string[] = []
    const seen = new Set<string>()
    for (const [name, schema] of tools) {
      for (const argument of pathLike(schema, '', [])) {
        const id = `${name}.${argument}`
        seen.add(id)
        if (!OWN_FILE_ARGS[name]?.includes(argument) && !(id in NEEDS_NO_RULE)) unruled.push(id)
      }
    }
    expect(unruled).toEqual([])
    // Nothing is excused that no longer exists, and every rule still names a real argument.
    expect(Object.keys(NEEDS_NO_RULE).filter((id) => !seen.has(id))).toEqual([])
    const stale = Object.entries(OWN_FILE_ARGS)
      // Not a tool a node is told about: browser_act and saved flows end in it.
      .filter(([name]) => name !== 'browser_upload_file')
      .flatMap(([name, keys]) => keys.filter((key) => !seen.has(`${name}.${key}`)).map((key) => `${name}.${key}`))
    expect(stale).toEqual([])
  })
})
