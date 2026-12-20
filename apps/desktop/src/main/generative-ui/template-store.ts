import { projectSuperoneHome } from '../superone-home'
import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { sanitizeAllowedOrigins } from '@superone/shared/generative-ui/cdn-allowlist'
import { parseWidgetLayout, type WidgetLayout } from '@superone/shared/generative-ui/types'
import { stripInjectedWidgetData } from '@superone/shared/generative-ui/widget-data'

export type TemplateScope = 'project' | 'user'

export interface TemplateRoots {
  project?: string
  /** Absent for a caller that saves into a place of its own instead (a bot: `project` is then its home). */
  user?: string
  /** Places read after those above and never saved into: for a bot, the project it works in and the library of its computer. */
  readOnly?: Array<{ scope: TemplateScope; root: string }>
}

export interface WidgetTemplate {
  id: string
  scope: TemplateScope
  title: string
  description?: string
  inputSchema?: Record<string, unknown>
  layout?: WidgetLayout
  allowedOrigins?: string[]
  version: number
  code: string
  createdAt: string
  updatedAt: string
  /** Read from a place the caller does not save into. */
  readOnly?: true
}

export interface SaveTemplateInput {
  id: string
  scope: TemplateScope
  code: string
  title: string
  description?: string
  inputSchema?: Record<string, unknown>
  layout?: WidgetLayout
}

const TEMPLATE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/

export function isValidTemplateId(id: string): boolean {
  return TEMPLATE_ID_PATTERN.test(id) && id.length <= 128
}

function widgetDir(root: string, scope: TemplateScope): string {
  return scope === 'user' ? join(root, 'widget') : join(projectSuperoneHome(root), 'widget')
}

function scopeRoots(roots: TemplateRoots): Array<{ scope: TemplateScope; root: string; readOnly?: true }> {
  const ordered: Array<{ scope: TemplateScope; root: string; readOnly?: true }> = []
  if (roots.project) ordered.push({ scope: 'project', root: roots.project })
  if (roots.user) ordered.push({ scope: 'user', root: roots.user })
  for (const place of roots.readOnly ?? []) ordered.push({ ...place, readOnly: true })
  return ordered
}

function rootFor(roots: TemplateRoots, scope: TemplateScope): string {
  if (scope === 'user') {
    if (!roots.user) throw new Error('no user root available for a user-scope template')
    return roots.user
  }
  if (!roots.project) throw new Error('no project root available for a project-scope template')
  return roots.project
}

function loadFrom(root: string, scope: TemplateScope, id: string): WidgetTemplate | null {
  const dir = join(widgetDir(root, scope), id)
  try {
    const meta = JSON.parse(readFileSync(join(dir, 'template.json'), 'utf-8')) as Partial<WidgetTemplate>
    // Templates saved before the store stripped the data prelude still carry it.
    const code = stripInjectedWidgetData(readFileSync(join(dir, 'widget.html'), 'utf-8'))
    const allowedOrigins = sanitizeAllowedOrigins(meta.allowedOrigins)
    return {
      id,
      scope,
      title: typeof meta.title === 'string' ? meta.title : id,
      description: typeof meta.description === 'string' ? meta.description : undefined,
      inputSchema: meta.inputSchema,
      layout: parseWidgetLayout(meta.layout),
      ...(allowedOrigins.length > 0 ? { allowedOrigins } : {}),
      version: typeof meta.version === 'number' ? meta.version : 1,
      code,
      createdAt: typeof meta.createdAt === 'string' ? meta.createdAt : '',
      updatedAt: typeof meta.updatedAt === 'string' ? meta.updatedAt : '',
    }
  } catch {
    return null
  }
}

/** Where a project keeps one template: `template.json` and `widget.html` are in it. */
export function projectTemplateDir(projectRoot: string, id: string): string {
  return join(widgetDir(projectRoot, 'project'), id)
}

export function readTemplate(roots: TemplateRoots, id: string): WidgetTemplate | null {
  if (!isValidTemplateId(id)) return null
  for (const { scope, root, readOnly } of scopeRoots(roots)) {
    const found = loadFrom(root, scope, id)
    if (found) return readOnly ? { ...found, readOnly } : found
  }
  return null
}

export function listTemplates(roots: TemplateRoots): WidgetTemplate[] {
  const byId = new Map<string, WidgetTemplate>()
  for (const { scope, root, readOnly } of scopeRoots(roots)) {
    let entries: string[]
    try {
      entries = readdirSync(widgetDir(root, scope), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    } catch {
      continue
    }
    for (const id of entries) {
      if (byId.has(id) || !isValidTemplateId(id)) continue
      const loaded = loadFrom(root, scope, id)
      if (loaded) byId.set(id, readOnly ? { ...loaded, readOnly } : loaded)
    }
  }
  return [...byId.values()]
}

/** `own`: the caller saves into a place of its own (a bot), and reads the others. */
export function formatTemplateList(templates: WidgetTemplate[], own = false): string {
  if (templates.length === 0) return ''
  const rows = [...templates]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((t) => {
      const schema = t.inputSchema ? ` Data: ${JSON.stringify(t.inputSchema)}` : ''
      return `- \`${t.id}\` (${own && !t.readOnly ? 'own' : t.scope}) — ${t.description || t.title}.${schema}`
    })
  return [
    '## Saved templates',
    '',
    `${own ? 'These widgets were saved for reuse: your own, and those of the project and the computer you work on, which you can render and not change.' : 'The user saved these widgets for reuse.'} When one fits the task, re-render it with`,
    '`widget_show({ template: "<id>", data: { ... } })` instead of writing new code.',
    '',
    ...rows,
    '',
    '---',
    '',
  ].join('\n')
}

function slugify(requested: string): string {
  const slug = requested
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return slug || 'widget'
}

export function allocateTemplateId(roots: TemplateRoots, requested: string, scope: TemplateScope): string {
  if (isValidTemplateId(requested) && templateExists(roots, requested, scope)) return requested
  return `${slugify(requested)}-${randomUUID().slice(0, 8)}`
}

export function templateExists(roots: TemplateRoots, id: string, scope: TemplateScope): boolean {
  if (!isValidTemplateId(id)) return false
  return existsSync(join(widgetDir(rootFor(roots, scope), scope), id, 'template.json'))
}

/**
 * The one writer behind the desktop dialog, the phone and `widget_save`. Both save actions
 * send the code a widget rendered with, so the store keeps only the widget's own source.
 */
export function saveTemplate(roots: TemplateRoots, input: SaveTemplateInput): WidgetTemplate {
  if (!isValidTemplateId(input.id)) throw new Error(`invalid widget template id: ${input.id}`)
  const code = stripInjectedWidgetData(input.code)
  const dir = join(widgetDir(rootFor(roots, input.scope), input.scope), input.id)
  const previous = loadFrom(rootFor(roots, input.scope), input.scope, input.id)
  const now = new Date().toISOString()
  const meta = {
    id: input.id,
    title: input.title,
    description: input.description,
    inputSchema: input.inputSchema,
    layout: parseWidgetLayout(input.layout),
    version: (previous?.version ?? 0) + 1,
    createdAt: previous?.createdAt || now,
    updatedAt: now,
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'widget.html'), code)
  writeFileSync(join(dir, 'template.json'), `${JSON.stringify(meta, null, 2)}\n`)
  return { ...meta, scope: input.scope, code }
}
