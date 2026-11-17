import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { builtinToolClass, type BuiltinToolClass } from '@superone/shared/environment'

const TOPIC = /^[a-z0-9-]+$/

function manualRoot(): string | null {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    process.env.SUPERONE_GUIDES_DIR,
    join(here, 'guides'),
    join(here, '../guides'),
    join(here, '../../guides'),
    join(here, '../../../../apps/desktop/src/main/mcp/guides'),
  ].filter((item): item is string => Boolean(item))
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

export function readSessionManual(domain: string, topic: string): { text: string } | { error: string } {
  if (!TOPIC.test(domain) || !TOPIC.test(topic)) return { error: 'unknown manual' }
  const root = manualRoot()
  if (!root) return { error: 'manuals are not installed' }
  const file = join(root, domain, `${topic}.md`)
  if (!existsSync(file)) return { error: 'unknown manual' }
  return { text: readFileSync(file, 'utf8') }
}

function configPath(nodeHome: string): string {
  const primary = join(nodeHome, 'config.json')
  const fallback = join(nodeHome, 'host-store.json')
  if (existsSync(fallback) && !existsSync(primary)) return fallback
  return existsSync(primary) ? primary : fallback
}

export function readHostConfig(nodeHome: string): Record<string, unknown> {
  const file = configPath(nodeHome)
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function writeHostConfig(nodeHome: string, document: Record<string, unknown>): void {
  const file = configPath(nodeHome)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
}

export interface HostToolInteraction {
  type: 'session_interaction'
  kind: 'config_confirm'
  tool: string
  args: unknown
}

export interface HostToolOutcome {
  ok: boolean
  result?: unknown
  error?: string
  code?: string
  hostAction: boolean
  interaction?: HostToolInteraction
}

export async function executeSessionHostTool(input: {
  nodeHome: string
  tool: string
  args?: Record<string, unknown>
  consumerLive?: boolean
  answerInteraction?: (interaction: HostToolInteraction) => Promise<'allow' | 'deny'>
  requestHostAction?: (tool: string) => Promise<unknown>
}): Promise<HostToolOutcome> {
  const toolClass: BuiltinToolClass | null = builtinToolClass(input.tool)
  if (!toolClass) return { ok: false, code: 'not_found', error: `unknown tool: ${input.tool}`, hostAction: false }
  if (toolClass === 'static') {
    const domain = typeof input.args?.domain === 'string' ? input.args.domain : ''
    const topic = typeof input.args?.topic === 'string' ? input.args.topic : ''
    const manual = readSessionManual(domain, topic)
    if ('error' in manual) return { ok: false, code: 'not_found', error: manual.error, hostAction: false }
    return { ok: true, result: { text: manual.text }, hostAction: false }
  }
  if (toolClass === 'host-store') {
    if (input.tool === 'config_apply') {
      const interaction: HostToolInteraction = {
        type: 'session_interaction',
        kind: 'config_confirm',
        tool: input.tool,
        args: input.args ?? {},
      }
      if (!input.answerInteraction) {
        return { ok: false, code: 'unavailable', error: 'confirmation cannot be routed', hostAction: false, interaction }
      }
      const answer = await input.answerInteraction(interaction)
      if (answer !== 'allow') return { ok: false, code: 'cancelled', error: 'confirmation denied', hostAction: false, interaction }
      const values = input.args?.values
      const next = values && typeof values === 'object' && !Array.isArray(values)
        ? { ...readHostConfig(input.nodeHome), ...(values as Record<string, unknown>) }
        : readHostConfig(input.nodeHome)
      writeHostConfig(input.nodeHome, next)
      return { ok: true, result: next, hostAction: false, interaction }
    }
    if (input.tool === 'config_read') {
      return { ok: true, result: readHostConfig(input.nodeHome), hostAction: false }
    }
    return { ok: false, code: 'unsupported', error: `${input.tool} is not served on this host`, hostAction: false }
  }
  if (input.consumerLive !== true) {
    return { ok: false, code: 'unavailable', error: 'no live executor', hostAction: false }
  }
  if (!input.requestHostAction) {
    return { ok: false, code: 'unavailable', error: 'no live executor', hostAction: false }
  }
  return { ok: true, result: await input.requestHostAction(input.tool), hostAction: true }
}
