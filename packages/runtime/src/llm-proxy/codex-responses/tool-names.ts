import { createHash } from 'node:crypto'
import { asArray, asObject, asString, get } from './helpers'

/**
 * Codex groups MCP and subagent tools into Responses `namespace` tools
 * (`{ type: 'namespace', name: 'mcp__server', tools: [{ type: 'function', name: 'tool' }] }`)
 * and expects calls back as `{ name: 'tool', namespace: 'mcp__server' }`.
 * Chat Completions has no namespaces, so nested functions are flattened to
 * `mcp__server__tool` and mapped back from the original request's tool list.
 */
export interface ResponsesToolName {
  name: string
  namespace?: string
}

export type ChatToolNameMap = ReadonlyMap<string, ResponsesToolName>

const DEFAULT_FUNCTION_NAMESPACE = 'functions'
// Common Chat Completions providers reject function names longer than 64 characters.
const MAX_CHAT_TOOL_NAME_LENGTH = 64
const NAME_HASH_LENGTH = 12

export function chatToolName(namespace: string | undefined, name: string): string {
  if (!namespace || namespace === DEFAULT_FUNCTION_NAMESPACE) return name
  const joined = `${namespace.replace(/_+$/, '')}__${name.replace(/^_+/, '')}`
  if (joined.length <= MAX_CHAT_TOOL_NAME_LENGTH) return joined
  const hash = createHash('sha1').update(joined).digest('hex').slice(0, NAME_HASH_LENGTH)
  return `${joined.slice(0, MAX_CHAT_TOOL_NAME_LENGTH - NAME_HASH_LENGTH - 1)}_${hash}`
}

export interface FlattenedNamespaceTool {
  chatName: string
  tool: unknown
}

/**
 * Nested `function` tools of every namespace, with the names they use on the
 * Chat side. Top-level functions keep their names; a flattened name that would
 * duplicate an earlier tool is skipped so providers never see duplicates.
 */
export function flattenNamespaceTools(tools: unknown): { flattened: FlattenedNamespaceTool[]; names: ChatToolNameMap } {
  const list = asArray(tools) ?? []
  const used = new Set<string>()
  for (const tool of list) {
    const name = asString(get(tool, 'name')) ?? asString(get(get(tool, 'function'), 'name'))
    if (asString(get(tool, 'type')) === 'function' && name) used.add(name)
  }
  const flattened: FlattenedNamespaceTool[] = []
  const names = new Map<string, ResponsesToolName>()
  for (const tool of list) {
    if (asString(get(tool, 'type')) !== 'namespace') continue
    const namespace = asString(get(tool, 'name'))
    for (const nested of asArray(get(tool, 'tools')) ?? []) {
      const name = asString(get(nested, 'name'))
      if (asString(get(nested, 'type')) !== 'function' || !name) continue
      const chatName = chatToolName(namespace, name)
      if (used.has(chatName)) continue
      used.add(chatName)
      flattened.push({ chatName, tool: nested })
      // The default `functions` namespace keeps bare names and needs no mapping.
      if (namespace && chatName !== name) names.set(chatName, { name, namespace })
    }
  }
  return { flattened, names }
}

export function responsesToolName(chatName: string, names: ChatToolNameMap | undefined): ResponsesToolName {
  return names?.get(chatName) ?? { name: chatName }
}

export interface ToolSummary {
  total: number
  function: number
  namespace: number
  namespaced: number
  other: number
  superone: number
}

/**
 * Tool counts for diagnostics: how many tools Codex sent and how many survived
 * conversion. Carries no names, descriptions or schemas, so it is safe to log.
 */
export function summarizeTools(body: unknown): ToolSummary {
  const tools = asArray(asObject(body)?.tools) ?? []
  const summary: ToolSummary = { total: tools.length, function: 0, namespace: 0, namespaced: 0, other: 0, superone: 0 }
  for (const tool of tools) {
    const entry = asObject(tool)
    if (entry?.type === 'function') summary.function++
    else if (entry?.type === 'namespace') {
      summary.namespace++
      summary.namespaced += asArray(entry.tools)?.length ?? 0
      if (entry.name === 'mcp__superone') summary.superone += asArray(entry.tools)?.length ?? 0
    } else summary.other++
    const name = asString(entry?.name) ?? asString(asObject(entry?.function)?.name)
    if (name?.startsWith('mcp__superone__')) summary.superone++
  }
  return summary
}
