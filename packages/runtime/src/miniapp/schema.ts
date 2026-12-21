import type {
  DevRegistryEntry,
  MiniAppManifest,
  MiniAppMediaEntry,
  MiniAppNetworkEntry,
  MiniAppPermissions,
  MiniAppToolDefinition,
  MiniAppToolInterceptRenderer,
  MiniAppToolRenderer,
  MiniAppToolResultRenderer,
} from '@superone/shared/miniapp-types'

export const APP_ID_RE = /^[a-z0-9][a-z0-9_-]*$/
const HOST_ENTRY_RE = /^[a-z0-9][a-z0-9_./-]*\.(?:js|mjs|cjs)$/i
const HTML_ENTRY_RE = /^[a-z0-9][a-z0-9_./-]*\.html?$/i
const TOOL_NAME_RE = /^[a-z0-9_]+$/
const TEMPLATE_NAME_RE = /^[a-z0-9_-]+$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const ALLOWED_MANIFEST_KEYS = new Set([
  'appId',
  'name',
  'main',
  'apiVersion',
  'version',
  'author',
  'description',
  'logo',
  'isDev',
  'background',
  'preferWidth',
  'permissions',
  'tools',
  'runningText',
  'templates',
])

const LEGACY_REMOVED_FIELDS = new Set(['host', 'agent', 'layout', 'composer', 'locale', 'webview'])

export interface DevLink {
  enabled: boolean
}

export interface DevRegistryFile {
  version: 1
  apps: DevRegistryEntry[]
}

export type ManifestParseResult =
  | { ok: true; manifest: MiniAppManifest }
  | { ok: false; errors: string[] }

export type DevLinkParseResult =
  | { ok: true; devLink: DevLink }
  | { ok: false; errors: string[] }

export type DevRegistryParseResult =
  | { ok: true; file: DevRegistryFile }
  | { ok: false; errors: string[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function hasParentTraversal(entry: string): boolean {
  return entry.split(/[\\/]/).includes('..')
}

function isValidUrl(value: string): boolean {
  try {
    new URL(value)
    return true
  } catch {
    return false
  }
}

function validatePermissions(raw: unknown, errors: string[]): MiniAppPermissions | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw)) {
    errors.push('permissions: must be an object')
    return undefined
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'network' && key !== 'media') {
      errors.push(`permissions.${key}: unknown permission key`)
    }
  }
  const out: MiniAppPermissions = {}
  if (raw.network !== undefined) {
    if (!Array.isArray(raw.network)) {
      errors.push('permissions.network: must be an array')
    } else {
      const entries: MiniAppNetworkEntry[] = []
      raw.network.forEach((item, index) => {
        if (!isRecord(item) || !isNonEmptyString(item.domain) || !isNonEmptyString(item.reason)) {
          errors.push(`permissions.network.${index}: domain and reason must be non-empty strings`)
          return
        }
        entries.push({ domain: item.domain, reason: item.reason })
      })
      out.network = entries
    }
  }
  if (raw.media !== undefined) {
    if (!Array.isArray(raw.media)) {
      errors.push('permissions.media: must be an array')
    } else {
      const entries: MiniAppMediaEntry[] = []
      raw.media.forEach((item, index) => {
        if (
          !isRecord(item)
          || (item.kind !== 'microphone' && item.kind !== 'camera')
          || !isNonEmptyString(item.reason)
        ) {
          errors.push(`permissions.media.${index}: kind must be microphone or camera with non-empty reason`)
          return
        }
        entries.push({ kind: item.kind, reason: item.reason })
      })
      out.media = entries
    }
  }
  return out
}

function validateToolRenderer(raw: unknown, prefix: string, errors: string[]): MiniAppToolRenderer | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw)) {
    errors.push(`${prefix}: must be an object`)
    return undefined
  }
  const renderer: MiniAppToolRenderer = {}
  if (raw.intercept !== undefined) {
    if (!isRecord(raw.intercept) || !isNonEmptyString(raw.intercept.template)) {
      errors.push(`${prefix}.intercept: template must be a non-empty string`)
    } else {
      const intercept: MiniAppToolInterceptRenderer = {
        template: raw.intercept.template,
        inputMerge: 'shallow-merge',
        onCancel: 'reject',
      }
      if (raw.intercept.inputMerge !== undefined) {
        if (raw.intercept.inputMerge !== 'shallow-merge' && raw.intercept.inputMerge !== 'replace') {
          errors.push(`${prefix}.intercept.inputMerge: must be shallow-merge or replace`)
        } else {
          intercept.inputMerge = raw.intercept.inputMerge
        }
      }
      if (raw.intercept.onCancel !== undefined) {
        if (raw.intercept.onCancel !== 'reject' && raw.intercept.onCancel !== 'resolve-empty') {
          errors.push(`${prefix}.intercept.onCancel: must be reject or resolve-empty`)
        } else {
          intercept.onCancel = raw.intercept.onCancel
        }
      }
      if (raw.intercept.timeoutMs !== undefined) {
        if (!isNonNegativeInt(raw.intercept.timeoutMs)) {
          errors.push(`${prefix}.intercept.timeoutMs: must be a non-negative integer`)
        } else {
          intercept.timeoutMs = raw.intercept.timeoutMs
        }
      }
      renderer.intercept = intercept
    }
  }
  if (raw.result !== undefined) {
    if (!isRecord(raw.result) || !isNonEmptyString(raw.result.template)) {
      errors.push(`${prefix}.result: template must be a non-empty string`)
    } else {
      const result: MiniAppToolResultRenderer = {
        template: raw.result.template,
        autoExpand: false,
      }
      if (raw.result.autoExpand !== undefined) {
        if (typeof raw.result.autoExpand !== 'boolean') {
          errors.push(`${prefix}.result.autoExpand: must be a boolean`)
        } else {
          result.autoExpand = raw.result.autoExpand
        }
      }
      renderer.result = result
    }
  }
  return renderer
}

function validateTools(
  raw: unknown,
  templates: Record<string, string> | undefined,
  errors: string[],
): MiniAppToolDefinition[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) {
    errors.push('tools: must be an array')
    return undefined
  }
  const out: MiniAppToolDefinition[] = []
  raw.forEach((item, index) => {
    const prefix = `tools.${index}`
    if (!isRecord(item)) {
      errors.push(`${prefix}: must be an object`)
      return
    }
    if (!isNonEmptyString(item.name) || !TOOL_NAME_RE.test(item.name)) {
      errors.push(`${prefix}.name: Tool name must be lowercase alphanumeric with underscores`)
    }
    if (!isNonEmptyString(item.description)) {
      errors.push(`${prefix}.description: must be a non-empty string`)
    }
    if (!isRecord(item.inputSchema) || item.inputSchema.type !== 'object') {
      errors.push(`${prefix}.inputSchema: must be an object schema with type "object"`)
    } else {
      if (item.inputSchema.properties !== undefined && !isRecord(item.inputSchema.properties)) {
        errors.push(`${prefix}.inputSchema.properties: must be an object`)
      }
      if (
        item.inputSchema.required !== undefined
        && (!Array.isArray(item.inputSchema.required) || !item.inputSchema.required.every((r) => typeof r === 'string'))
      ) {
        errors.push(`${prefix}.inputSchema.required: must be an array of strings`)
      }
    }
    const renderer = validateToolRenderer(item.renderer, `${prefix}.renderer`, errors)
    if (item.standalone === true && !renderer?.result?.template) {
      errors.push(`${prefix}: standalone tools require renderer.result.template to render their result UI`)
    }
    if (item.timeoutMs !== undefined && !isPositiveInt(item.timeoutMs)) {
      errors.push(`${prefix}.timeoutMs: must be a positive integer`)
    }
    if (renderer?.intercept?.template && !(templates && renderer.intercept.template in templates)) {
      errors.push(`${prefix}.renderer.intercept.template: must reference a key in manifest.templates`)
    }
    if (renderer?.result?.template && !(templates && renderer.result.template in templates)) {
      errors.push(`${prefix}.renderer.result.template: must reference a key in manifest.templates`)
    }
    if (isNonEmptyString(item.name) && isNonEmptyString(item.description) && isRecord(item.inputSchema)) {
      const def: MiniAppToolDefinition = {
        name: item.name,
        description: item.description,
        inputSchema: item.inputSchema,
        ...(typeof item.displayName === 'string' ? { displayName: item.displayName } : {}),
        ...(typeof item.runningText === 'string' ? { runningText: item.runningText } : {}),
        ...(typeof item.inputSummaryField === 'string' ? { inputSummaryField: item.inputSummaryField } : {}),
        ...(typeof item.resultSummaryField === 'string' ? { resultSummaryField: item.resultSummaryField } : {}),
        ...(typeof item.showResult === 'boolean' ? { showResult: item.showResult } : {}),
        ...(typeof item.groupable === 'boolean' ? { groupable: item.groupable } : {}),
        ...(renderer ? { renderer } : {}),
        ...(typeof item.standalone === 'boolean' ? { standalone: item.standalone } : {}),
        ...(isPositiveInt(item.timeoutMs) ? { timeoutMs: item.timeoutMs } : {}),
      }
      out.push(def)
    }
  })
  return out
}

export function parseManifest(raw: unknown): ManifestParseResult {
  if (!isRecord(raw)) {
    return { ok: false, errors: ['manifest: must be an object'] }
  }
  const errors: string[] = []
  for (const key of Object.keys(raw)) {
    if (key === 'toolSlug') continue
    if (LEGACY_REMOVED_FIELDS.has(key)) {
      errors.push(`${key}: removed in Mini-App API v2; move UI/shell calls to window.superone.*`)
      continue
    }
    if (!ALLOWED_MANIFEST_KEYS.has(key)) {
      errors.push(`${key}: unknown manifest property`)
    }
  }
  if (raw.apiVersion !== undefined) {
    if (raw.apiVersion === 1) {
      errors.push('apiVersion: Mini-App API v1 is no longer supported; migrate to apiVersion 2 (see v2 backend context.rpc/context.events and frontend window.superone.backend)')
    } else if (raw.apiVersion !== 2) {
      errors.push('apiVersion: must be 2 when specified')
    }
  }
  if (!isNonEmptyString(raw.appId) || !APP_ID_RE.test(raw.appId)) {
    errors.push('appId: appId must be lowercase alphanumeric, hyphens, or underscores')
  }
  if (!isNonEmptyString(raw.name)) {
    errors.push('name: must be a non-empty string')
  }
  if (!isNonEmptyString(raw.main) || !HOST_ENTRY_RE.test(raw.main) || hasParentTraversal(raw.main)) {
    errors.push('main: must be a relative JavaScript file path inside the mini-app root')
  }
  if (raw.version !== undefined && typeof raw.version !== 'string') {
    errors.push('version: must be a string')
  }
  if (raw.description !== undefined && typeof raw.description !== 'string') {
    errors.push('description: must be a string')
  }
  if (raw.logo !== undefined && typeof raw.logo !== 'string') {
    errors.push('logo: must be a string')
  }
  if (raw.isDev !== undefined && typeof raw.isDev !== 'boolean') {
    errors.push('isDev: must be a boolean')
  }
  if (raw.background !== undefined && typeof raw.background !== 'boolean') {
    errors.push('background: must be a boolean')
  }
  if (raw.runningText !== undefined && typeof raw.runningText !== 'string') {
    errors.push('runningText: must be a string')
  }
  if (raw.preferWidth !== undefined) {
    if (
      typeof raw.preferWidth !== 'number'
      || !Number.isInteger(raw.preferWidth)
      || raw.preferWidth < 400
      || raw.preferWidth > 2000
    ) {
      errors.push('preferWidth: must be an integer between 400 and 2000')
    }
  }
  let author: MiniAppManifest['author']
  if (raw.author !== undefined) {
    if (!isRecord(raw.author) || !isNonEmptyString(raw.author.name)) {
      errors.push('author: name must be a non-empty string')
    } else {
      author = { name: raw.author.name }
      if (raw.author.email !== undefined) {
        if (typeof raw.author.email !== 'string' || !EMAIL_RE.test(raw.author.email)) {
          errors.push('author.email: must be a valid email address')
        } else {
          author.email = raw.author.email
        }
      }
      if (raw.author.url !== undefined) {
        if (typeof raw.author.url !== 'string' || !isValidUrl(raw.author.url)) {
          errors.push('author.url: must be a valid URL')
        } else {
          author.url = raw.author.url
        }
      }
    }
  }
  let templates: Record<string, string> | undefined
  if (raw.templates !== undefined) {
    if (!isRecord(raw.templates)) {
      errors.push('templates: must be an object')
    } else {
      templates = {}
      for (const [name, entry] of Object.entries(raw.templates)) {
        if (!TOOL_NAME_RE.test(name) && !TEMPLATE_NAME_RE.test(name)) {
          errors.push(`templates.${name}: Template name must be lowercase alphanumeric with hyphens or underscores`)
        }
        if (!isNonEmptyString(entry) || !HTML_ENTRY_RE.test(entry) || hasParentTraversal(entry)) {
          errors.push(`templates.${name}: template must be a relative HTML file path inside the mini-app root`)
          continue
        }
        templates[name] = entry
      }
    }
  }
  const permissions = validatePermissions(raw.permissions, errors)
  const tools = validateTools(raw.tools, templates, errors)
  if (errors.length > 0) {
    return { ok: false, errors }
  }
  const manifest: MiniAppManifest = {
    appId: raw.appId as string,
    name: raw.name as string,
    main: raw.main as string,
    apiVersion: 2,
    ...(typeof raw.version === 'string' ? { version: raw.version } : {}),
    ...(author ? { author } : {}),
    ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
    ...(typeof raw.logo === 'string' ? { logo: raw.logo } : {}),
    ...(typeof raw.isDev === 'boolean' ? { isDev: raw.isDev } : {}),
    ...(typeof raw.background === 'boolean' ? { background: raw.background } : {}),
    ...(typeof raw.preferWidth === 'number' ? { preferWidth: raw.preferWidth } : {}),
    ...(permissions ? { permissions } : {}),
    ...(tools ? { tools } : {}),
    ...(typeof raw.runningText === 'string' ? { runningText: raw.runningText } : {}),
    ...(templates ? { templates } : {}),
  }
  return { ok: true, manifest }
}

export function parseDevLink(raw: unknown): DevLinkParseResult {
  if (!isRecord(raw)) {
    return { ok: false, errors: ['devLink: must be an object'] }
  }
  const errors: string[] = []
  for (const key of Object.keys(raw)) {
    if (key !== 'enabled') {
      errors.push(`${key}: unknown property`)
    }
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    errors.push('enabled: must be a boolean')
  }
  if (errors.length > 0) {
    return { ok: false, errors }
  }
  return { ok: true, devLink: { enabled: raw.enabled === undefined ? true : (raw.enabled as boolean) } }
}

export function parseDevRegistryFile(raw: unknown): DevRegistryParseResult {
  if (!isRecord(raw)) {
    return { ok: false, errors: ['devRegistry: must be an object'] }
  }
  const errors: string[] = []
  if (raw.version !== 1) {
    errors.push('version: must be 1')
  }
  if (!Array.isArray(raw.apps)) {
    errors.push('apps: must be an array')
    return { ok: false, errors }
  }
  const apps: DevRegistryEntry[] = []
  raw.apps.forEach((item, index) => {
    if (
      !isRecord(item)
      || !isNonEmptyString(item.appId)
      || !isNonEmptyString(item.sourceDir)
      || !isNonEmptyString(item.distDir)
      || !isNonEmptyString(item.name)
      || !isNonNegativeInt(item.registeredAt)
      || !isNonNegativeInt(item.lastSeenAt)
    ) {
      errors.push(`apps.${index}: invalid dev registry entry`)
      return
    }
    apps.push({
      appId: item.appId,
      sourceDir: item.sourceDir,
      distDir: item.distDir,
      name: item.name,
      registeredAt: item.registeredAt,
      lastSeenAt: item.lastSeenAt,
    })
  })
  if (errors.length > 0) {
    return { ok: false, errors }
  }
  return { ok: true, file: { version: 1, apps } }
}
