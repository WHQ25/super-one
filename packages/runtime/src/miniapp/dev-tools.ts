import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { jsonToolReply, type MiniappToolCallContext, type MiniappToolReply } from './mcp-tools'
import type { MiniAppRuntime } from './runtime'

export interface MiniappDevToolDeps {
  runtime: MiniAppRuntime
  reloadControllerView?: (input: {
    sessionId: string
    environmentId: string
    projectId: string | null
    appId: string
    signal?: AbortSignal
  }) => Promise<{ reloaded: boolean; note?: string }>
  previewControllerView?: (input: {
    sessionId: string
    environmentId: string
    projectId: string | null
    appId: string
    appName: string
    tool: string
    toolLabel: string
    phase: 'intercept' | 'result' | 'standalone'
    templatePath: string
    input: Record<string, unknown>
    result?: unknown
    running: boolean
    width?: number
    signal?: AbortSignal
  }) => Promise<{ opened: boolean; note?: string }>
}

export async function executeMiniappDevSetup(
  ctx: MiniappToolCallContext,
  args: {
    name: string
    slug: string
    directory: string
    scope?: 'project' | 'user'
    template?: 'vanilla' | 'react'
    description?: string
  },
  deps: Pick<MiniappDevToolDeps, 'runtime'>,
): Promise<MiniappToolReply> {
  try {
    const scope = args.scope ?? 'project'
    const result = await deps.runtime.setupDev({
      projectId: scope === 'project' ? ctx.projectId : null,
      name: args.name,
      appId: args.slug,
      targetDir: args.directory,
      template: args.template,
      description: args.description,
    })
    return jsonToolReply({
      status: 'ok',
      ...result,
      buildRequired: args.template === 'react',
    })
  } catch (error) {
    return jsonToolReply({ error: error instanceof Error ? error.message : String(error) }, true)
  }
}

export async function executeMiniappDevRegister(
  ctx: MiniappToolCallContext,
  args: {
    directory: string
    installScope?: 'user' | 'project' | 'none'
    force?: boolean
    name?: string
  },
  deps: Pick<MiniappDevToolDeps, 'runtime'>,
): Promise<MiniappToolReply> {
  try {
    const entry = await deps.runtime.service.registerDevMiniApp(args.directory, args.name)
    const scope = args.installScope ?? 'none'
    let installedAt: string | undefined
    if (scope !== 'none') {
      const targetProjectId = scope === 'project' ? ctx.projectId : null
      if (scope === 'project' && !targetProjectId) {
        return jsonToolReply({ error: 'installScope="project" requires an active project' }, true)
      }
      await deps.runtime.installDev({ appId: entry.appId, scope, projectId: targetProjectId })
      installedAt = scope
    }
    return jsonToolReply({ status: 'ok', entry, ...(installedAt ? { installedScope: installedAt } : {}) })
  } catch (error) {
    return jsonToolReply({ error: error instanceof Error ? error.message : String(error) }, true)
  }
}

export async function executeMiniappDevPack(
  args: { appDir: string; outputDir: string },
  deps: Pick<MiniappDevToolDeps, 'runtime'>,
): Promise<MiniappToolReply> {
  try {
    const result = await deps.runtime.pack({ sourceDir: args.appDir, outputPath: args.outputDir })
    return jsonToolReply({ status: 'ok', ...result })
  } catch (error) {
    return jsonToolReply({ error: error instanceof Error ? error.message : String(error) }, true)
  }
}

export async function executeMiniappDevUpdateTypes(
  args: { appDir: string },
  deps: Pick<MiniappDevToolDeps, 'runtime'>,
): Promise<MiniappToolReply> {
  try {
    const detected = await deps.runtime.service.detectStandaloneApp(args.appDir)
    if (!detected) {
      return jsonToolReply({ error: `No mini-app manifest found in ${args.appDir}` }, true)
    }
    const existing = await deps.runtime.devRegistry.lookupByAppId(detected.manifest.appId)
    if (!existing) {
      await deps.runtime.service.registerDevMiniApp(args.appDir)
    }
    const result = await deps.runtime.updateTypes(detected.manifest.appId)
    return jsonToolReply({ status: 'ok', appId: detected.manifest.appId, ...result })
  } catch (error) {
    return jsonToolReply({ error: error instanceof Error ? error.message : String(error) }, true)
  }
}

export async function executeMiniappDevReload(
  ctx: MiniappToolCallContext,
  args: { appId: string },
  deps: MiniappDevToolDeps,
): Promise<MiniappToolReply> {
  try {
    const host = await deps.runtime.hostRestart({ projectId: ctx.projectId, appId: args.appId })
    if (!deps.reloadControllerView) {
      return jsonToolReply({
        status: 'headless',
        appId: args.appId,
        host,
        note: 'Backend host restarted; no desktop UI attached to reload views.',
      })
    }
    const view = await deps.reloadControllerView({
      sessionId: ctx.sessionId,
      environmentId: deps.runtime.environmentId,
      projectId: ctx.projectId,
      appId: args.appId,
      signal: ctx.signal,
    })
    return jsonToolReply({
      status: view.reloaded ? 'reloaded' : 'headless',
      appId: args.appId,
      host,
      ...(view.note ? { note: view.note } : {}),
    })
  } catch (error) {
    return jsonToolReply({ error: error instanceof Error ? error.message : String(error) }, true)
  }
}

export async function executeMiniappDevPreview(
  ctx: MiniappToolCallContext,
  args: {
    appId: string
    tool: string
    phase: 'intercept' | 'result' | 'standalone'
    input?: Record<string, unknown>
    result?: unknown
    running?: boolean
    width?: number
  },
  deps: MiniappDevToolDeps,
): Promise<MiniappToolReply> {
  try {
    const apps = await deps.runtime.list(ctx.projectId)
    const entry = apps.find((item) => item.id === args.appId)
    if (!entry || entry.orphan) {
      return jsonToolReply({ error: `Mini-app not found: ${args.appId}` }, true)
    }
    const toolDef = entry.manifest.tools?.find((item) => item.name === args.tool)
    if (!toolDef) {
      return jsonToolReply({ error: `Tool "${args.tool}" not declared by "${args.appId}"` }, true)
    }
    const templateKey = args.phase === 'intercept'
      ? toolDef.renderer?.intercept?.template
      : toolDef.renderer?.result?.template
    const templatePath = templateKey ? entry.manifest.templates?.[templateKey] : undefined
    if (!templatePath) {
      return jsonToolReply({ error: `Tool "${args.tool}" has no template for phase "${args.phase}"` }, true)
    }
    const assetDir = entry.distDir ?? entry.installDir
    if (!existsSync(join(assetDir, templatePath))) {
      return jsonToolReply({ error: `Template file missing: ${templatePath}` }, true)
    }
    if (!deps.previewControllerView) {
      return jsonToolReply({
        status: 'headless',
        appId: entry.id,
        tool: toolDef.name,
        phase: args.phase,
        note: 'No desktop UI attached to render tool preview.',
      })
    }
    const outcome = await deps.previewControllerView({
      sessionId: ctx.sessionId,
      environmentId: deps.runtime.environmentId,
      projectId: ctx.projectId,
      appId: entry.id,
      appName: entry.manifest.name,
      tool: toolDef.name,
      toolLabel: toolDef.displayName ?? toolDef.name,
      phase: args.phase,
      templatePath,
      input: args.input ?? {},
      result: args.result,
      running: args.running === true,
      width: args.width,
      signal: ctx.signal,
    })
    return jsonToolReply({
      status: outcome.opened ? 'opened' : 'headless',
      appId: entry.id,
      tool: toolDef.name,
      phase: args.phase,
      ...(outcome.note ? { note: outcome.note } : {}),
    })
  } catch (error) {
    return jsonToolReply({ error: error instanceof Error ? error.message : String(error) }, true)
  }
}
