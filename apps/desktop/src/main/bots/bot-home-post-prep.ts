import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type {
  BotHomeAppViewRef,
  BotHomeArtifactRef,
  BotHomeEntry,
  BotHomeId,
  BotHomeWidgetPayload,
} from '@superone/shared/bot-home'
import { BINARY_SNIFF_BYTES } from '@superone/shared/file-preview'
import { isNativeTemplateId, nativeTypeFromTemplateId } from '@superone/shared/generative-ui/native-widgets'
import { validateNativeViewSpec } from '@superone/shared/generative-ui/native-view'
import { suggestedTaskToolResult } from '@superone/runtime/collaboration/suggested-task'
import { isPathWithinAllowed, resolveRealPath } from '@superone/runtime/fs'
import { buildFilesPreviewerPayload } from '../generative-ui/files-previewer-payload'
import { buildNativeWidgetPayload } from '../generative-ui/native-widget-payload'
import { buildWidgetPayload } from '../generative-ui/widget-payload'
import { ensureZoneDir } from '../environment/zone-owner'
import type { OwnTemplates } from '../generative-ui/mcp-server'
import { mediaGenOutputDir } from '../media-gen/paths'
import { mediaFileGrants } from '../media/media-file-grants'

export interface BotHomePostPrepContext {
  botId: string
  homeId: BotHomeId
  environmentId: string
  homePath?: string
  sessionId?: string
  requestId?: string | null
  replyToEntryId?: string
  authorKind?: 'bot' | 'system'
  text?: string
  postKey?: string
  readyToSettle?: boolean
  resolveTemplates?: (id: string) => Promise<OwnTemplates>
  isAuthorizedFile?: (filePath: string) => boolean
  isAuthorizedDelegatedSession?: (parentSessionId: string, targetSessionId: string) => boolean
  isAuthorizedOwnedSession?: (targetSessionId: string) => boolean
  lookupExistingByPostKey?: (postKey: string) => {
    entry: BotHomeEntry
    requestId: string | null
    payloadHash: string | null
  } | null
  resolveOwnedAppView?: (input: {
    botId: string
    environmentId: string
    sessionId: string
    viewId: string
    appId: string
    resourceUri: string
  }) => Promise<BotHomeAppViewRef | null>
}

export interface PreparedBotHomePost {
  widget?: BotHomeWidgetPayload
  appView?: BotHomeAppViewRef
  artifacts?: BotHomeArtifactRef[]
  payloadHash: string
  suggestion?: {
    suggestionId: string
    title: string
    tldr: string
    prompt: string
    cwd?: string
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function deriveHostSuggestionId(homeId: BotHomeId, postKey?: string): string {
  if (postKey && postKey.trim()) {
    return `sug_${createHash('sha256').update(`${homeId}\0${postKey.trim()}`).digest('hex').slice(0, 24)}`
  }
  return `sug_${randomUUID()}`
}

function deriveGenerationId(homeId: BotHomeId, postKey?: string): string {
  if (postKey && postKey.trim()) {
    return `gen_${createHash('sha256').update(`${homeId}\0${postKey.trim()}`).digest('hex').slice(0, 16)}`
  }
  return randomUUID()
}

export function createAuthorizedBotFileChecker(ctx: {
  botId: string
  homePath?: string
  sessionId?: string
  extraCheck?: (filePath: string) => boolean
}): (filePath: string) => boolean {
  const roots: string[] = []
  if (ctx.homePath) roots.push(resolveRealPath(ctx.homePath))
  try {
    roots.push(resolveRealPath(mediaGenOutputDir(ctx.sessionId ?? ctx.botId)))
  } catch { /* Only the explicit Home root is available. */ }
  return (rawPath: string) => {
    const trimmed = rawPath.trim()
    if (!trimmed) return false
    const abs = isAbsolute(trimmed)
      ? resolve(trimmed)
      : (ctx.homePath ? resolve(ctx.homePath, trimmed) : '')
    if (!abs) return false
    const real = resolveRealPath(abs)
    if (ctx.extraCheck && ctx.extraCheck(real)) return true
    if (roots.length === 0) return false
    return isPathWithinAllowed(real, roots)
  }
}

function resolveCanonicalAuthorizedLocalPath(
  rawPath: string,
  ctx: BotHomePostPrepContext,
  isFileAllowed: (path: string) => boolean,
  label: string,
): { path?: string; error?: string } {
  if (ctx.environmentId !== 'local') {
    return { error: `[Error] ${label} cannot reference local host file paths on remote environment "${ctx.environmentId}".` }
  }
  const trimmed = rawPath.trim()
  if (!trimmed) {
    return { error: `[Error] ${label} requires a non-empty file path.` }
  }
  const abs = isAbsolute(trimmed)
    ? resolve(trimmed)
    : (ctx.homePath ? resolve(ctx.homePath, trimmed) : '')
  if (!abs) {
    return { error: `[Error] ${label} relative path "${trimmed}" cannot be resolved without an authorized Bot Home root.` }
  }
  const canonical = resolveRealPath(abs)
  if (!isFileAllowed(canonical)) {
    return { error: `[Error] ${label} is outside authorized Bot roots: ${trimmed}` }
  }
  return { path: canonical }
}

function canonicalizeMediaEntryForFingerprint(
  raw: unknown,
  ctx: BotHomePostPrepContext,
  isFileAllowed: (path: string) => boolean,
  label: string,
): { normalized?: Record<string, unknown>; fingerprint?: Record<string, unknown>; error?: string } {
  const obj = asObject(raw)
  if (!obj) return { error: `[Error] ${label} must be an object.` }
  const next: Record<string, unknown> = { ...obj }
  const fp: Record<string, unknown> = {}
  if (typeof obj.note === 'string') fp.note = obj.note
  if (typeof obj.label === 'string') fp.label = obj.label
  if (typeof obj.mediaType === 'string') fp.mediaType = obj.mediaType

  if (typeof obj.path === 'string' && obj.path.trim()) {
    const resolved = resolveCanonicalAuthorizedLocalPath(obj.path, ctx, isFileAllowed, label)
    if (resolved.error || !resolved.path) return { error: resolved.error }
    next.path = resolved.path
    fp.path = resolved.path
    return { normalized: next, fingerprint: fp }
  }
  if (typeof obj.base64 === 'string' && obj.base64.trim()) {
    if (ctx.environmentId !== 'local') {
      return { error: `[Error] ${label} byte uploads are not supported on remote environment "${ctx.environmentId}".` }
    }
    const bytes = Buffer.from(obj.base64, 'base64')
    if (bytes.length === 0) return { error: `[Error] ${label}.base64 did not decode to any bytes.` }
    fp.base64Sha256 = createHash('sha256').update(bytes).digest('hex')
    return { normalized: next, fingerprint: fp }
  }
  return { normalized: next, fingerprint: fp }
}

function prevalidateAndNormalizeWidgetInput(
  rawWidget: unknown,
  ctx: BotHomePostPrepContext,
  isFileAllowed: (path: string) => boolean,
): {
  kind?: 'none' | 'task-suggestion' | 'view' | 'files-previewer' | 'native-media' | 'saved-template' | 'inline-code'
  template?: string
  rawCode?: string
  title?: string
  layout?: 'fluid' | 'fixed'
  data?: Record<string, unknown>
  widgetId?: string
  fingerprint?: unknown
  error?: string
} {
  if (rawWidget === undefined || rawWidget === null) return { kind: 'none', fingerprint: null }
  const obj = asObject(rawWidget)
  if (!obj) return { error: '[Error] widget must be an object.' }

  const template = typeof obj.template === 'string' && obj.template.trim() ? obj.template.trim() : undefined
  const rawCode = typeof obj.widget_code === 'string'
    ? obj.widget_code
    : (typeof obj.code === 'string' ? obj.code : undefined)
  const title = typeof obj.title === 'string' ? obj.title.trim() : ''
  const layout = obj.layout === 'fluid' || obj.layout === 'fixed' ? obj.layout : undefined
  const data = asObject(obj.data) ? { ...(obj.data as Record<string, unknown>) } : undefined
  const widgetId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `w_${randomUUID()}`

  if (template && rawCode) {
    return { error: '[Error] widget accepts either template or widget_code, not both.' }
  }
  if (!template && !rawCode) {
    return { error: '[Error] widget requires either template or widget_code.' }
  }

  if (template && isNativeTemplateId(template)) {
    const nativeType = nativeTypeFromTemplateId(template)
    if (!nativeType) {
      return { error: `[Error] Unknown native widget template "${template}".` }
    }
    if (nativeType === 'add-to-gallery') {
      return { error: '[Error] @native/action/add-to-gallery is not used in Bot Home. Use @native/ui/media-gallery instead.' }
    }
    if (nativeType === 'task-suggestion') {
      try {
        suggestedTaskToolResult(data ?? {})
      } catch (err) {
        return { error: `[Error] ${err instanceof Error ? err.message : String(err)}` }
      }
      const sugTitle = typeof data?.title === 'string' ? data.title.trim() : ''
      const sugTldr = typeof data?.tldr === 'string' ? data.tldr.trim() : ''
      const sugPrompt = typeof data?.prompt === 'string' ? data.prompt.trim() : ''
      const sugCwd = typeof data?.cwd === 'string' && data.cwd.trim() ? data.cwd.trim() : undefined
      if (!sugTitle || !sugTldr || !sugPrompt) {
        return { error: '[Error] @native/ui/task-suggestion requires data.title, data.tldr, and data.prompt.' }
      }
      return {
        kind: 'task-suggestion',
        template,
        title: title || sugTitle,
        data: { title: sugTitle, tldr: sugTldr, prompt: sugPrompt, ...(sugCwd ? { cwd: sugCwd } : {}) },
        widgetId,
        fingerprint: { template, title: title || sugTitle, data: { title: sugTitle, tldr: sugTldr, prompt: sugPrompt, cwd: sugCwd ?? null } },
      }
    }
    if (nativeType === 'view') {
      const validated = validateNativeViewSpec(data)
      if (!validated.spec) {
        return { error: validated.error ?? '[Error] Invalid @native/ui/view specification.' }
      }
      return {
        kind: 'view',
        template,
        title: title || 'View',
        data: { spec: validated.spec },
        widgetId,
        fingerprint: { template, title: title || 'View', view: validated.spec },
      }
    }
    if (nativeType === 'files-previewer') {
      if (ctx.environmentId !== 'local') {
        return { error: `[Error] @native/ui/files-previewer is not supported on remote environment "${ctx.environmentId}" without source-host file authorization.` }
      }
      if (!ctx.homePath) {
        return { error: '[Error] @native/ui/files-previewer requires an authorized Bot Home root.' }
      }
      const rawFiles = Array.isArray(data?.files) ? data.files : []
      const normalizedFiles: Array<Record<string, unknown>> = []
      const fpFiles: Array<Record<string, unknown>> = []
      for (const [idx, item] of rawFiles.entries()) {
        const rec = asObject(item)
        const filePath = typeof rec?.path === 'string' ? rec.path.trim() : ''
        if (filePath) {
          const resolved = resolveCanonicalAuthorizedLocalPath(filePath, ctx, isFileAllowed, `files[${idx}].path`)
          if (resolved.error || !resolved.path) return { error: resolved.error }
          normalizedFiles.push({ ...rec, path: resolved.path })
          fpFiles.push({ path: resolved.path, ...(typeof rec?.note === 'string' ? { note: rec.note } : {}) })
        } else {
          normalizedFiles.push(rec ?? {})
          fpFiles.push({ path: '' })
        }
      }
      const nextData = { ...(data ?? {}), files: normalizedFiles }
      return {
        kind: 'files-previewer',
        template,
        title: title || 'Files',
        data: nextData,
        widgetId,
        fingerprint: { template, title: title || 'Files', files: fpFiles },
      }
    }

    const nextData: Record<string, unknown> = { ...(data ?? {}) }
    const fpData: Record<string, unknown> = {}
    if (typeof nextData.prompt === 'string') fpData.prompt = nextData.prompt
    if (typeof nextData.note === 'string') fpData.note = nextData.note
    if (typeof nextData.initialPosition === 'number') fpData.initialPosition = nextData.initialPosition
    if (nextData.params) fpData.params = nextData.params
    if (nextData.warnings) fpData.warnings = nextData.warnings

    if (nativeType === 'before-after') {
      const beforeRes = canonicalizeMediaEntryForFingerprint(nextData.before, ctx, isFileAllowed, 'before')
      if (beforeRes.error) return { error: beforeRes.error }
      const afterRes = canonicalizeMediaEntryForFingerprint(nextData.after, ctx, isFileAllowed, 'after')
      if (afterRes.error) return { error: afterRes.error }
      nextData.before = beforeRes.normalized
      nextData.after = afterRes.normalized
      fpData.before = beforeRes.fingerprint
      fpData.after = afterRes.fingerprint
    } else {
      const field = nativeType === 'media-gallery'
        ? 'items'
        : nativeType === 'video-gallery'
          ? 'videos'
          : 'images'
      const rawArr = Array.isArray(nextData[field]) ? (nextData[field] as unknown[]) : []
      const normArr: unknown[] = []
      const fpArr: unknown[] = []
      for (const [idx, entry] of rawArr.entries()) {
        const res = canonicalizeMediaEntryForFingerprint(entry, ctx, isFileAllowed, `${field}[${idx}]`)
        if (res.error) return { error: res.error }
        normArr.push(res.normalized)
        fpArr.push(res.fingerprint)
      }
      nextData[field] = normArr
      fpData[field] = fpArr
    }

    return {
      kind: 'native-media',
      template,
      title: title || 'Media',
      data: nextData,
      widgetId,
      fingerprint: { template, title: title || 'Media', data: fpData },
    }
  }

  if (template) {
    if (ctx.environmentId !== 'local' && !ctx.resolveTemplates) {
      return { error: `[Error] Saved widget templates are unavailable for remote environment "${ctx.environmentId}".` }
    }
    return {
      kind: 'saved-template',
      template,
      title: title || template,
      layout,
      data: data ?? {},
      widgetId,
      fingerprint: { template, title: title || template, layout: layout ?? null, data: data ?? {} },
    }
  }

  return {
    kind: 'inline-code',
    rawCode,
    title: title || 'Widget',
    layout,
    data: data ?? {},
    widgetId,
    fingerprint: { code: rawCode, title: title || 'Widget', layout: layout ?? null, data: data ?? {} },
  }
}

async function materializeWidget(
  pre: ReturnType<typeof prevalidateAndNormalizeWidgetInput>,
  ctx: BotHomePostPrepContext,
  isFileAllowed: (path: string) => boolean,
): Promise<{
  widget?: BotHomeWidgetPayload
  suggestion?: PreparedBotHomePost['suggestion']
  error?: string
}> {
  if (!pre.kind || pre.kind === 'none') return {}
  const widgetId = pre.widgetId ?? `w_${randomUUID()}`

  if (pre.kind === 'task-suggestion') {
    const sugTitle = String(pre.data?.title ?? '')
    const sugTldr = String(pre.data?.tldr ?? '')
    const sugPrompt = String(pre.data?.prompt ?? '')
    const sugCwd = typeof pre.data?.cwd === 'string' ? pre.data.cwd : undefined
    const suggestionId = deriveHostSuggestionId(ctx.homeId, ctx.postKey)
    return {
      widget: {
        id: widgetId,
        template: pre.template,
        title: pre.title || sugTitle,
        suggestionId,
        data: {
          title: sugTitle,
          tldr: sugTldr,
          prompt: sugPrompt,
          ...(sugCwd ? { cwd: sugCwd } : {}),
          suggestionId,
          botId: ctx.botId,
        },
      },
      suggestion: {
        suggestionId,
        title: sugTitle,
        tldr: sugTldr,
        prompt: sugPrompt,
        ...(sugCwd ? { cwd: sugCwd } : {}),
      },
    }
  }

  if (pre.kind === 'view') {
    const preparedTitle = pre.title || 'View'
    return {
      widget: {
        id: widgetId,
        template: pre.template,
        title: preparedTitle,
        data: { kind: 'native', nativeType: 'view', title: preparedTitle, view: pre.data?.spec },
      },
    }
  }

  if (pre.kind === 'files-previewer') {
    const built = await buildFilesPreviewerPayload(pre.title || 'Files', pre.data, {
      root: resolveRealPath(ctx.homePath!),
      fs: {
        exists: (p) => isFileAllowed(p) && existsSync(p),
        stat: (p) => {
          const st = statSync(p)
          return { size: st.size, isFile: st.isFile() }
        },
        head: (p) => {
          const fd = openSync(p, 'r')
          try {
            const buf = new Uint8Array(BINARY_SNIFF_BYTES)
            const n = readSync(fd, buf, 0, BINARY_SNIFF_BYTES, 0)
            return buf.subarray(0, n)
          } finally {
            closeSync(fd)
          }
        },
        realpath: resolveRealPath,
      },
      grantMedia: (p) => {
        if (isFileAllowed(p)) mediaFileGrants().add(p)
      },
    })
    if (!built.payload) {
      return { error: built.error ?? '[Error] Invalid @native/ui/files-previewer payload.' }
    }
    return {
      widget: {
        id: widgetId,
        template: pre.template,
        title: built.payload.title,
        data: built.payload,
      },
    }
  }

  if (pre.kind === 'native-media') {
    const nativeType = nativeTypeFromTemplateId(pre.template!)
    if (!nativeType || nativeType === 'files-previewer' || nativeType === 'view' || nativeType === 'task-suggestion') {
      return { error: `[Error] Unsupported native template "${pre.template}".` }
    }
    const outputDir = mediaGenOutputDir(ctx.sessionId ?? ctx.botId)
    const hasByteItems = Boolean(
      pre.data && Object.values(pre.data).some((v) => {
        if (Array.isArray(v)) return v.some((item) => Boolean(asObject(item)?.base64))
        return Boolean(asObject(v)?.base64)
      }),
    )
    if (ctx.environmentId === 'local' && hasByteItems) {
      ensureZoneDir(outputDir, null)
    }
    const built = buildNativeWidgetPayload(nativeType, pre.title || 'Media', pre.data, {
      outputDir,
      generationId: deriveGenerationId(ctx.homeId, ctx.postKey),
      resolveRoot: ctx.homePath,
      grantFile: (p) => {
        if (isFileAllowed(p)) mediaFileGrants().add(p)
      },
      fileExists: (p) => isFileAllowed(p) && existsSync(p),
    })
    if (!built.payload) {
      return { error: built.error ?? `[Error] Invalid ${pre.template} payload.` }
    }
    return {
      widget: {
        id: widgetId,
        template: pre.template,
        title: built.payload.title,
        data: built.payload,
      },
    }
  }

  const saved = pre.kind === 'saved-template'
  const store = saved ? await ctx.resolveTemplates?.(pre.template!) : undefined
  let built: ReturnType<typeof buildWidgetPayload>
  try {
    built = buildWidgetPayload(store?.roots ?? (saved && ctx.homePath ? { project: ctx.homePath } : {}), {
      title: pre.title || pre.template || 'Widget',
      ...(saved ? { template: pre.template } : { widget_code: pre.rawCode }),
      data: pre.data,
      layout: pre.layout,
    })
  } finally {
    store?.done?.()
  }
  if (!built.payload) {
    return { error: `[Error] ${built.error ?? 'Invalid widget payload.'}` }
  }
  return {
    widget: {
      id: widgetId,
      ...(built.payload.templateId ? { template: built.payload.templateId } : pre.template ? { template: pre.template } : {}),
      title: built.payload.title,
      code: built.payload.widget_code,
      ...(built.payload.layout ? { layout: built.payload.layout } : {}),
      ...(built.payload.allowedOrigins?.length ? { allowedOrigins: built.payload.allowedOrigins } : {}),
      data: pre.data ?? {},
    },
  }
}

async function prepareAppView(
  rawAppView: unknown,
  ctx: BotHomePostPrepContext,
): Promise<{ appView?: BotHomeAppViewRef; fingerprint?: unknown; error?: string }> {
  if (rawAppView === undefined || rawAppView === null) return { fingerprint: null }
  const obj = asObject(rawAppView)
  if (!obj) return { error: '[Error] appView must be an object.' }

  const viewId = typeof obj.viewId === 'string' ? obj.viewId.trim() : ''
  const appId = typeof obj.appId === 'string' ? obj.appId.trim() : ''
  const resourceUri = typeof obj.resourceUri === 'string' ? obj.resourceUri.trim() : ''
  if (!viewId || !appId || !resourceUri) {
    return { error: '[Error] appView requires viewId, appId, and resourceUri.' }
  }
  const requestedEnv = typeof obj.environmentId === 'string' && obj.environmentId.trim()
    ? obj.environmentId.trim()
    : ctx.environmentId
  if (requestedEnv !== ctx.environmentId) {
    return { error: `[Error] appView environment "${requestedEnv}" does not match Bot environment "${ctx.environmentId}".` }
  }

  const callerSessionId = ctx.sessionId?.trim() || ''
  const requestedSessionId = typeof obj.sessionId === 'string' && obj.sessionId.trim() ? obj.sessionId.trim() : ''
  let targetSessionId: string
  if (callerSessionId) {
    if (!requestedSessionId || requestedSessionId === callerSessionId) {
      targetSessionId = callerSessionId
    } else if (ctx.isAuthorizedDelegatedSession?.(callerSessionId, requestedSessionId)) {
      targetSessionId = requestedSessionId
    } else {
      return { error: `[Error] appView session "${requestedSessionId}" is not authorized for caller session "${callerSessionId}".` }
    }
  } else {
    if (!requestedSessionId) {
      return { error: '[Error] appView requires an owned source sessionId.' }
    }
    targetSessionId = requestedSessionId
  }

  if (!ctx.resolveOwnedAppView) {
    return { error: '[Error] appView verification is unavailable on this host.' }
  }
  const verified = await ctx.resolveOwnedAppView({
    botId: ctx.botId,
    environmentId: ctx.environmentId,
    sessionId: targetSessionId,
    viewId,
    appId,
    resourceUri,
  })
  if (
    !verified
    || verified.state === 'unavailable'
    || verified.viewId !== viewId
    || verified.appId !== appId
    || verified.resourceUri !== resourceUri
    || verified.environmentId !== ctx.environmentId
    || verified.sessionId !== targetSessionId
  ) {
    const reason = verified?.unavailableReason ? `: ${verified.unavailableReason}` : ''
    return { error: `[Error] appView "${viewId}" is unavailable or not owned by this Bot session${reason}.` }
  }
  const finalTitle = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : verified.title
  return {
    appView: {
      ...verified,
      ...(finalTitle ? { title: finalTitle } : {}),
    },
    fingerprint: {
      viewId,
      appId,
      resourceUri,
      environmentId: ctx.environmentId,
      sessionId: targetSessionId,
      title: finalTitle ?? null,
    },
  }
}

function prevalidateArtifacts(
  rawArtifacts: unknown,
  ctx: BotHomePostPrepContext,
  isFileAllowed: (path: string) => boolean,
): { artifacts?: BotHomeArtifactRef[]; fingerprint?: unknown; error?: string } {
  if (rawArtifacts === undefined || rawArtifacts === null) return { fingerprint: [] }
  if (!Array.isArray(rawArtifacts)) return { error: '[Error] artifacts must be an array.' }
  if (rawArtifacts.length === 0) return { fingerprint: [] }
  const allowedKinds = new Set(['file', 'image', 'chart', 'widget', 'archive', 'report', 'data'])
  const out: BotHomeArtifactRef[] = []
  const fp: unknown[] = []
  const callerSessionId = ctx.sessionId?.trim() || ''

  for (const [index, raw] of rawArtifacts.entries()) {
    const obj = asObject(raw)
    if (!obj) return { error: `[Error] artifacts[${index}] must be an object.` }
    const artifactId = typeof obj.artifactId === 'string' && obj.artifactId.trim() ? obj.artifactId.trim() : ''
    const kind = typeof obj.kind === 'string' && allowedKinds.has(obj.kind) ? (obj.kind as BotHomeArtifactRef['kind']) : null
    const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : ''
    if (!artifactId || !kind || !label) {
      return { error: `[Error] artifacts[${index}] requires artifactId, valid kind, and label.` }
    }

    const rawEnv = typeof obj.environmentId === 'string' && obj.environmentId.trim() ? obj.environmentId.trim() : undefined
    if (rawEnv && rawEnv !== ctx.environmentId) {
      return { error: `[Error] artifacts[${index}].environmentId "${rawEnv}" does not match source environment "${ctx.environmentId}".` }
    }

    const rawSessionId = typeof obj.sessionId === 'string' && obj.sessionId.trim() ? obj.sessionId.trim() : undefined
    let verifiedSessionId: string | undefined
    if (callerSessionId) {
      if (!rawSessionId || rawSessionId === callerSessionId) {
        verifiedSessionId = callerSessionId
      } else if (ctx.isAuthorizedDelegatedSession?.(callerSessionId, rawSessionId)) {
        verifiedSessionId = rawSessionId
      } else {
        return { error: `[Error] artifacts[${index}].sessionId "${rawSessionId}" is not authorized for caller session "${callerSessionId}".` }
      }
    } else if (rawSessionId) {
      if (ctx.isAuthorizedOwnedSession && !ctx.isAuthorizedOwnedSession(rawSessionId)) {
        return { error: `[Error] artifacts[${index}].sessionId "${rawSessionId}" is not an owned session of this Bot.` }
      }
      verifiedSessionId = rawSessionId
    }

    const rawPath = typeof obj.path === 'string' && obj.path.trim() ? obj.path.trim() : undefined
    let resolvedPath: string | undefined
    if (rawPath) {
      const checked = resolveCanonicalAuthorizedLocalPath(rawPath, ctx, isFileAllowed, `artifacts[${index}].path`)
      if (checked.error || !checked.path) return { error: checked.error }
      resolvedPath = checked.path
    }

    const item: BotHomeArtifactRef = {
      artifactId,
      kind,
      label,
      ...(resolvedPath ? { path: resolvedPath } : {}),
      ...(typeof obj.mimeType === 'string' && obj.mimeType.trim() ? { mimeType: obj.mimeType.trim() } : {}),
      environmentId: ctx.environmentId,
      ...(verifiedSessionId ? { sessionId: verifiedSessionId } : {}),
      ...(typeof obj.summary === 'string' && obj.summary.trim() ? { summary: obj.summary.trim() } : {}),
    }
    out.push(item)
    fp.push(item)
  }
  return { artifacts: out, fingerprint: fp }
}

export async function prepareBotHomePost(
  raw: {
    widget?: unknown
    widgets?: unknown
    appView?: unknown
    artifacts?: unknown
  },
  ctx: BotHomePostPrepContext,
): Promise<{ prepared?: PreparedBotHomePost; error?: string }> {
  const widgetInputs: unknown[] = []
  if (raw.widget !== undefined && raw.widget !== null) widgetInputs.push(raw.widget)
  if (Array.isArray(raw.widgets)) widgetInputs.push(...raw.widgets)
  else if (raw.widgets !== undefined && raw.widgets !== null) {
    return { error: '[Error] widgets must be an array.' }
  }
  if (widgetInputs.length > 1) {
    return { error: '[Error] A Home post may include at most one rich widget item.' }
  }
  if (widgetInputs.length > 0 && raw.appView !== undefined && raw.appView !== null) {
    return { error: '[Error] A Home post may include either widget or appView, not both.' }
  }

  const isFileAllowed = createAuthorizedBotFileChecker({
    botId: ctx.botId,
    homePath: ctx.homePath,
    sessionId: ctx.sessionId,
    extraCheck: ctx.isAuthorizedFile,
  })

  const preWidget = widgetInputs.length === 1
    ? prevalidateAndNormalizeWidgetInput(widgetInputs[0], ctx, isFileAllowed)
    : { kind: 'none' as const, fingerprint: null }
  if (preWidget.error) return { error: preWidget.error }

  const appViewRes = await prepareAppView(raw.appView, ctx)
  if (appViewRes.error) return { error: appViewRes.error }

  const artifactsRes = prevalidateArtifacts(raw.artifacts, ctx, isFileAllowed)
  if (artifactsRes.error) return { error: artifactsRes.error }

  const payloadHash = createHash('sha256')
    .update(JSON.stringify({
      requestId: ctx.requestId ?? null,
      replyToEntryId: ctx.replyToEntryId ?? null,
      authorKind: ctx.authorKind ?? 'bot',
      ...(ctx.readyToSettle ? { readyToSettle: true } : {}),
      text: typeof ctx.text === 'string' ? ctx.text : '',
      widget: preWidget.fingerprint ?? null,
      artifacts: artifactsRes.fingerprint ?? [],
      appView: appViewRes.fingerprint ?? null,
    }))
    .digest('hex')

  const postKey = ctx.postKey?.trim()
  if (postKey && ctx.lookupExistingByPostKey) {
    const existing = ctx.lookupExistingByPostKey(postKey)
    if (existing) {
      if (existing.requestId !== (ctx.requestId ?? null) || (existing.payloadHash && existing.payloadHash !== payloadHash)) {
        return { error: `[Error] postKey ${postKey} was already used for a different request or payload.` }
      }
      const existingWidget = existing.entry.widgets?.[0]
      return {
        prepared: {
          ...(existingWidget ? { widget: existingWidget } : {}),
          ...(existing.entry.artifacts?.length ? { artifacts: existing.entry.artifacts } : {}),
          ...(existing.entry.appView ? { appView: existing.entry.appView } : {}),
          payloadHash,
        },
      }
    }
  }

  const widgetRes = await materializeWidget(preWidget, ctx, isFileAllowed)
  if (widgetRes.error) return { error: widgetRes.error }

  if (ctx.environmentId === 'local' && artifactsRes.artifacts?.length) {
    for (const artifact of artifactsRes.artifacts) {
      if (artifact.path && isFileAllowed(artifact.path) && existsSync(artifact.path)) {
        mediaFileGrants().add(artifact.path)
      }
    }
  }

  return {
    prepared: {
      ...(widgetRes.widget ? { widget: widgetRes.widget } : {}),
      ...(widgetRes.suggestion ? { suggestion: widgetRes.suggestion } : {}),
      ...(appViewRes.appView ? { appView: appViewRes.appView } : {}),
      ...(artifactsRes.artifacts ? { artifacts: artifactsRes.artifacts } : {}),
      payloadHash,
    },
  }
}
