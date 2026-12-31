import { readFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botHomeIdFor, type BotHomeAppViewRef, type BotHomeChangeEvent } from '@superone/shared/bot-home'
import { projectBotHomeEntryToChatMessage } from '@superone/shared/bot-home-projection'
import { parseNativeWidgetResult } from '@superone/shared/generative-ui/native-widgets'
import { applySuggestedTaskUpdate, findSuggestedTask } from '@superone/shared/suggested-task'
import { resolveRealPath } from '@superone/runtime/fs'
import { runDatabaseMigrations } from '../db/database-migrations'
import { saveBotSessionRole } from '../db/db-bot-home'
import { saveTemplate } from '../generative-ui/template-store'
import { executeWidgetShowTool } from '../generative-ui/mcp-server'
import { mediaGenOutputDir } from '../media-gen/paths'
import { mediaFileGrants } from '../media/media-file-grants'
import { BotHomeService } from './bot-home-service'
import { publishBotHomePost } from './bot-home-publication'
import { prepareBotHomePost } from './bot-home-post-prep'
import { BotService } from './bot-service'
import { ensureBotsSchema } from '../db/db-bots'
import { CORE_TABLES_DDL, memorySqlite } from '../test-utils/memory-sqlite'

const temps: string[] = []
afterEach(() => {
  while (temps.length > 0) {
    try {
      rmSync(temps.pop()!, { recursive: true, force: true })
    } catch { continue }
  }
})

describe('Seq 20 & 21 · Ordinary task-suggestion widget, atomic host-bound suggestions, shared post prep, appView verification, and forward semantics', () => {
  it('supports ordinary widget_show with @native/ui/task-suggestion while preserving historical session_suggest_task rows and keeping homeBound off', async () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'superone-sug-cwd-'))
    temps.push(repoDir)
    const res = await executeWidgetShowTool({
      title: 'Follow-up cleanup',
      template: '@native/ui/task-suggestion',
      data: {
        title: 'Clean up old cache',
        tldr: 'Remove unused cache keys',
        prompt: 'Delete obsolete keys in cache-store.ts.',
        cwd: repoDir,
        botId: 'spoofed-bot',
        homeBound: true,
        suggestionId: 'spoofed-id',
      },
    })
    expect(res.isError).toBeUndefined()
    const rawText = res.content[0]?.text ?? ''
    const parsed = parseNativeWidgetResult(rawText)
    expect(parsed?.nativeType).toBe('task-suggestion')
    expect(parsed?.taskSuggestion?.botId).toBeUndefined()
    expect(parsed?.taskSuggestion?.homeBound).toBeUndefined()
    expect(parsed?.taskSuggestion?.suggestionId).not.toBe('spoofed-id')
    expect(parsed?.taskSuggestion?.taskId).toBe(parsed?.taskSuggestion?.suggestionId)

    const taskId = parsed!.taskSuggestion!.taskId!
    const widgetMessages = [
      {
        id: 'm1',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            toolName: 'mcp__superone__widget_show',
            toolUseId: 'tu-1',
            input: JSON.stringify({
              template: '@native/ui/task-suggestion',
              title: 'Follow-up cleanup',
              data: {
                title: 'Clean up old cache',
                tldr: 'Remove unused cache keys',
                prompt: 'Delete obsolete keys in cache-store.ts.',
                cwd: repoDir,
              },
            }),
            status: 'complete',
          },
          { type: 'tool_result', toolUseId: 'tu-1', summary: rawText },
        ],
      },
    ]
    expect(findSuggestedTask(widgetMessages, taskId)).toEqual({
      input: {
        title: 'Clean up old cache',
        tldr: 'Remove unused cache keys',
        prompt: 'Delete obsolete keys in cache-store.ts.',
        cwd: repoDir,
      },
    })
    const updated = applySuggestedTaskUpdate(widgetMessages, taskId, { status: 'launched', sessionId: 'sess-new-1' })
    expect(findSuggestedTask(updated, taskId)?.state).toEqual({ status: 'launched', sessionId: 'sess-new-1' })

    const legacyTaskId = '11111111-1111-4111-8111-111111111111'
    const legacyMessages = [
      {
        id: 'm0',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            toolName: 'mcp__superone__session_suggest_task',
            toolUseId: 'tu-legacy',
            input: JSON.stringify({ title: 'Legacy task', tldr: 'Still works', prompt: 'Run legacy task.' }),
            status: 'complete',
          },
          { type: 'tool_result', toolUseId: 'tu-legacy', summary: JSON.stringify({ taskId: legacyTaskId, status: 'pending' }) },
        ],
      },
    ]
    expect(findSuggestedTask(legacyMessages, legacyTaskId)?.input.title).toBe('Legacy task')
  })

  it('ignores spoofed suggestionId across two Homes, inserts entry+suggestion atomically with rollback on failure, replays idempotently, and deduplicates concurrent launches', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-sug-atomic-'))
    temps.push(dir)
    const db = new Database(join(dir, 'home.db'))
    runDatabaseMigrations(db)
    const emitted: BotHomeChangeEvent[] = []
    const home = new BotHomeService({
      db: () => db,
      resolveBot: (botId) => ({
        botId,
        projectPath: join(dir, botId),
        environmentId: 'local',
        paused: false,
        deleted: false,
      }),
      authorize: () => true,
      onChange: (ev) => emitted.push(ev),
    })

    const prepA = await prepareBotHomePost(
      {
        widget: {
          template: '@native/ui/task-suggestion',
          data: {
            suggestionId: 'spoofed-global-id',
            title: 'Home A Task',
            tldr: 'A summary',
            prompt: 'Run task for A',
          },
        },
      },
      { botId: 'bot-a', homeId: botHomeIdFor('bot-a'), environmentId: 'local', postKey: 'shared-key' },
    )
    const prepB = await prepareBotHomePost(
      {
        widget: {
          template: '@native/ui/task-suggestion',
          data: {
            suggestionId: 'spoofed-global-id',
            title: 'Home B Task',
            tldr: 'B summary',
            prompt: 'Run task for B',
          },
        },
      },
      { botId: 'bot-b', homeId: botHomeIdFor('bot-b'), environmentId: 'local', postKey: 'shared-key' },
    )
    expect(prepA.error).toBeUndefined()
    expect(prepB.error).toBeUndefined()
    expect(prepA.prepared?.suggestion?.suggestionId).not.toBe('spoofed-global-id')
    expect(prepB.prepared?.suggestion?.suggestionId).not.toBe('spoofed-global-id')
    expect(prepA.prepared?.suggestion?.suggestionId).not.toBe(prepB.prepared?.suggestion?.suggestionId)

    const postA = home.commitPost({
      botId: 'bot-a',
      postKey: 'shared-key',
      text: 'Card A',
      widget: prepA.prepared!.widget,
    })
    const postB = home.commitPost({
      botId: 'bot-b',
      postKey: 'shared-key',
      text: 'Card B',
      widget: prepB.prepared!.widget,
    })
    const sugIdA = postA.entry.widgets![0]!.suggestionId!
    const sugIdB = postB.entry.widgets![0]!.suggestionId!
    expect(sugIdA).not.toBe(sugIdB)
    expect(home.getSuggestion('bot-a', sugIdA)?.prompt).toBe('Run task for A')
    expect(home.getSuggestion('bot-b', sugIdB)?.prompt).toBe('Run task for B')
    expect(home.getSuggestion('bot-a', sugIdB)).toBeNull()

    const replayA = home.commitPost({
      botId: 'bot-a',
      postKey: 'shared-key',
      text: 'Card A',
      widget: prepA.prepared!.widget,
    })
    expect(replayA.deduplicated).toBe(true)
    expect(replayA.entry.entryId).toBe(postA.entry.entryId)
    expect(replayA.entry.widgets![0]!.suggestionId).toBe(sugIdA)

    const principalDesktop = { principalId: 'desktop:owner', kind: 'desktop_window' as const }
    const principalPhone = { principalId: 'phone:device-1', kind: 'paired_phone' as const }
    const firstLaunch = home.claimSuggestionLaunch({ botId: 'bot-a', suggestionId: sugIdA }, principalDesktop)
    const secondLaunch = home.claimSuggestionLaunch({ botId: 'bot-a', suggestionId: sugIdA }, principalPhone)
    expect(firstLaunch.deduplicated).toBe(false)
    expect(secondLaunch.deduplicated).toBe(true)
    expect(secondLaunch.suggestion.launchedRequestId).toBe(firstLaunch.suggestion.launchedRequestId)

    db.exec(`
      CREATE TRIGGER fail_sug_insert BEFORE INSERT ON bot_home_suggestions
      WHEN NEW.title = 'FAIL_ATOMIC'
      BEGIN
        SELECT RAISE(ABORT, 'simulated suggestion failure');
      END;
    `)
    const beforeCount = (db.prepare('SELECT COUNT(*) AS c FROM bot_home_entries WHERE bot_id = ?').get('bot-a') as { c: number }).c
    const beforeEmits = emitted.length
    expect(() =>
      home.commitPost({
        botId: 'bot-a',
        text: 'Must roll back',
        widget: {
          id: 'w-fail',
          template: '@native/ui/task-suggestion',
          data: { title: 'FAIL_ATOMIC', tldr: 'boom', prompt: 'boom' },
        },
      }),
    ).toThrow(/simulated suggestion failure/)
    const afterCount = (db.prepare('SELECT COUNT(*) AS c FROM bot_home_entries WHERE bot_id = ?').get('bot-a') as { c: number }).c
    expect(afterCount).toBe(beforeCount)
    expect(emitted.length).toBe(beforeEmits)
    db.close()
  })

  it('prepares saved templates, native widgets, authorized files, and real owned appViews while failing closed on unauthorized or forged references', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-post-prep-'))
    temps.push(dir)
    const homePath = join(dir, 'bot-home')
    const outsidePath = join(dir, 'outside-secret.txt')
    mkdirSync(homePath, { recursive: true })
    writeFileSync(join(homePath, 'notes.md'), '# Authorized note\nHello', 'utf8')
    writeFileSync(outsidePath, 'TOP SECRET', 'utf8')

    saveTemplate(
      { project: homePath },
      {
        id: 'kpi-card',
        scope: 'project',
        title: 'KPI Card',
        code: '<div>KPI: {{value}}</div>',
        layout: 'fixed',
      },
    )

    const savedPrep = await prepareBotHomePost(
      { widget: { template: 'kpi-card', title: 'Live KPI', data: { value: 42 } } },
      { botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', homePath },
    )
    expect(savedPrep.error).toBeUndefined()
    expect(savedPrep.prepared?.widget?.code).toContain('KPI:')

    const projectedSaved = projectBotHomeEntryToChatMessage(
      {
        entryId: 'e-saved',
        homeId: botHomeIdFor('bot-1'),
        botId: 'bot-1',
        position: 1,
        revision: 1,
        changeSeq: 1,
        authorKind: 'bot',
        authorId: 'bot-1',
        requestId: null,
        status: 'completed',
        text: '',
        widgets: [savedPrep.prepared!.widget!],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      { providerId: 'claude' },
    )
    const toolBlocks = projectedSaved.content.filter((b) => b.type === 'tool_use')
    expect(toolBlocks).toHaveLength(1)
    expect(JSON.stringify(projectedSaved.content)).not.toContain('Widget unavailable')

    const missingTemplate = await prepareBotHomePost(
      { widget: { template: 'does-not-exist', data: {} } },
      { botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', homePath },
    )
    expect(missingTemplate.error).toMatch(/No widget template named/)

    const okFiles = await prepareBotHomePost(
      { widget: { template: '@native/ui/files-previewer', title: 'Notes', data: { files: [{ path: 'notes.md', note: 'Safe' }] } } },
      { botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', homePath },
    )
    expect(okFiles.error).toBeUndefined()
    const badFiles = await prepareBotHomePost(
      { widget: { template: '@native/ui/files-previewer', title: 'Leak', data: { files: [{ path: outsidePath }] } } },
      { botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', homePath },
    )
    expect(badFiles.error).toMatch(/outside authorized Bot roots/)

    const badArtifact = await prepareBotHomePost(
      { artifacts: [{ artifactId: 'a1', kind: 'file', label: 'Secret', path: outsidePath }] },
      { botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', homePath },
    )
    expect(badArtifact.error).toMatch(/outside authorized Bot roots/)

    const addGallery = await prepareBotHomePost(
      { widget: { template: '@native/action/add-to-gallery', data: { images: [] } } },
      { botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', homePath },
    )
    expect(addGallery.error).toMatch(/media-gallery/)

    const validView: BotHomeAppViewRef = {
      viewId: 'inst-1',
      appId: 'calendar',
      resourceUri: 'ui://calendar/month',
      environmentId: 'local',
      sessionId: 'home-sess-1',
      configGeneration: 3,
      configFingerprint: 'fp-abc',
      toolName: 'open_month',
      title: 'Calendar',
      state: 'available',
    }
    const resolver = async (q: { sessionId: string; viewId: string; appId: string; resourceUri: string }) => {
      if (q.sessionId === 'home-sess-1' && q.viewId === 'inst-1' && q.appId === 'calendar' && q.resourceUri === 'ui://calendar/month') {
        return validView
      }
      return null
    }

    const okAppView = await prepareBotHomePost(
      { appView: { viewId: 'inst-1', appId: 'calendar', resourceUri: 'ui://calendar/month', sessionId: 'home-sess-1' } },
      { botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', homePath, resolveOwnedAppView: resolver },
    )
    expect(okAppView.error).toBeUndefined()
    expect(okAppView.prepared?.appView?.configGeneration).toBe(3)
    expect(okAppView.prepared?.appView?.configFingerprint).toBe('fp-abc')

    const forgedAppView = await prepareBotHomePost(
      { appView: { viewId: 'inst-forged', appId: 'calendar', resourceUri: 'ui://calendar/month', sessionId: 'home-sess-1' } },
      { botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', homePath, resolveOwnedAppView: resolver },
    )
    expect(forgedAppView.error).toMatch(/unavailable or not owned/)

    const foreignSessionAppView = await prepareBotHomePost(
      { appView: { viewId: 'inst-1', appId: 'calendar', resourceUri: 'ui://calendar/month', sessionId: 'foreign-sess-9' } },
      { botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', homePath, resolveOwnedAppView: resolver },
    )
    expect(foreignSessionAppView.error).toMatch(/unavailable or not owned/)
  })

  it('returns actual assigned session or explicit null on forwardToBot and rejects unauthorized target sessionId', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-fwd-semantics-'))
    temps.push(dir)
    const db = memorySqlite(CORE_TABLES_DDL)
    ensureBotsSchema(db)
    const { setDbForTest } = await import('../db/database').catch(() => ({ setDbForTest: null }))
    void setDbForTest

    const directCalls: Array<{ sessionId: string; content: string }> = []
    const forwardHome = vi.fn(async ({ content }: { botId: string; content: string }) => {
      if (content === 'direct-behavior-reply') {
        return { sessionId: null, entryId: 'entry-direct-1', requestId: 'req-direct-1' }
      }
      return { sessionId: 'older-peer-session', entryId: 'entry-peer-1', requestId: 'req-peer-1' }
    })

    const fakeBotRow = {
      id: 'b-fwd',
      slug: 'bfwd',
      name: 'FwdBot',
      homePath: join(dir, 'home'),
      isMain: false,
      reviewEnabled: false,
      pausedAt: null,
      spec: { version: 1, name: 'FwdBot', description: '', runtime: { harnessId: 'claude' as const }, computer: { kind: 'host' as const } },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    const svc = new BotService({
      superoneHome: () => dir,
      isEnabled: () => true,
      defaultHarness: () => 'claude',
      getSession: () => null,
      disposeSession: async () => {},
      sendToSession: async (sessionId, content) => {
        directCalls.push({ sessionId, content })
      },
    })
    vi.spyOn(svc as unknown as { requireBot: () => typeof fakeBotRow }, 'requireBot').mockReturnValue(fakeBotRow)
    vi.spyOn(svc, 'sessionBot').mockImplementation((sid) =>
      sid === 'authorized-home-1' ? { bot: fakeBotRow, role: 'home' } : null,
    )
    svc.setLifecycleListener({ forwardHome })

    const peerRes = await svc.forwardToBot('b-fwd', 'route to older peer')
    expect(peerRes).toEqual({
      botId: 'b-fwd',
      sessionId: 'older-peer-session',
      projectPath: fakeBotRow.homePath,
      entryId: 'entry-peer-1',
      requestId: 'req-peer-1',
    })

    const directRes = await svc.forwardToBot('b-fwd', 'direct-behavior-reply')
    expect(directRes).toEqual({
      botId: 'b-fwd',
      sessionId: null,
      projectPath: fakeBotRow.homePath,
      entryId: 'entry-direct-1',
      requestId: 'req-direct-1',
    })

    await expect(svc.forwardToBot('b-fwd', 'notice', { sessionId: 'foreign-session' })).rejects.toThrow(/not an authorized session/)
    expect(directCalls).toHaveLength(0)

    await svc.forwardToBot('b-fwd', 'notice', { sessionId: 'authorized-home-1' })
    expect(directCalls).toEqual([{ sessionId: 'authorized-home-1', content: 'notice' }])
    saveBotSessionRole(db, { sessionId: 'authorized-home-1', botId: 'b-fwd', role: 'home', createdAt: new Date().toISOString() })
    db.close()
  })

  it('Seq 25 #1: retries postKey idempotently for path and base64 media galleries without duplicate file writes and rejects changed payloads', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-postkey-retry-'))
    temps.push(dir)
    const homePath = join(dir, 'bot-home')
    mkdirSync(join(homePath, 'sub'), { recursive: true })
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=',
      'base64',
    )
    const pngB64 = pngBytes.toString('base64')
    const pngB64Other = Buffer.concat([pngBytes, Buffer.from([0x01])]).toString('base64')
    const relImg = 'sub/chart.png'
    writeFileSync(join(homePath, relImg), pngBytes)

    const db = new Database(join(dir, 'home.db'))
    runDatabaseMigrations(db)
    const emitted: BotHomeChangeEvent[] = []
    const home = new BotHomeService({
      db: () => db,
      resolveBot: (botId) => ({
        botId,
        projectPath: homePath,
        environmentId: 'local',
        paused: false,
        deleted: false,
      }),
      authorize: () => true,
      onChange: (ev) => emitted.push(ev),
    })

    const sessionId = `sess-postkey-${Date.now()}`
    const outDir = mediaGenOutputDir(sessionId)
    temps.push(outDir)

    const baseCtx = {
      botId: 'bot-pk',
      homeId: botHomeIdFor('bot-pk'),
      environmentId: 'local',
      homePath,
      sessionId,
      lookupExistingByPostKey: (key: string) => home.lookupPostByKey('bot-pk', key),
    }

    const pathWidget = {
      template: '@native/ui/media-gallery',
      title: 'Charts',
      data: { items: [{ path: relImg, note: 'Relative path chart' }] },
    }
    const p1 = await prepareBotHomePost({ widget: pathWidget }, { ...baseCtx, text: 'Path gallery', postKey: 'pk-path-1' })
    expect(p1.error).toBeUndefined()
    const c1 = home.commitPost({
      botId: 'bot-pk',
      postKey: 'pk-path-1',
      payloadHash: p1.prepared!.payloadHash,
      text: 'Path gallery',
      widget: p1.prepared!.widget,
    })
    expect(c1.deduplicated).toBe(false)
    const changesAfterPath1 = emitted.length

    const p2 = await prepareBotHomePost({ widget: pathWidget }, { ...baseCtx, text: 'Path gallery', postKey: 'pk-path-1' })
    expect(p2.error).toBeUndefined()
    expect(p2.prepared!.payloadHash).toBe(p1.prepared!.payloadHash)
    const c2 = home.commitPost({
      botId: 'bot-pk',
      postKey: 'pk-path-1',
      payloadHash: p2.prepared!.payloadHash,
      text: 'Path gallery',
      widget: p2.prepared!.widget,
    })
    expect(c2.deduplicated).toBe(true)
    expect(c2.entry.entryId).toBe(c1.entry.entryId)
    expect(emitted.length).toBe(changesAfterPath1)

    const bytesWidget = {
      template: '@native/ui/media-gallery',
      title: 'Rendered bytes',
      data: { items: [{ base64: pngB64, mediaType: 'image/png', note: 'Byte item' }] },
    }
    const b1 = await prepareBotHomePost({ widget: bytesWidget }, { ...baseCtx, text: 'Bytes gallery', postKey: 'pk-bytes-1' })
    expect(b1.error).toBeUndefined()
    const bc1 = home.commitPost({
      botId: 'bot-pk',
      postKey: 'pk-bytes-1',
      payloadHash: b1.prepared!.payloadHash,
      text: 'Bytes gallery',
      widget: b1.prepared!.widget,
    })
    expect(bc1.deduplicated).toBe(false)
    const filesAfterFirst = readdirSync(outDir).sort()
    expect(filesAfterFirst.length).toBeGreaterThan(0)
    const changesAfterBytes1 = emitted.length

    const b2 = await prepareBotHomePost({ widget: bytesWidget }, { ...baseCtx, text: 'Bytes gallery', postKey: 'pk-bytes-1' })
    expect(b2.error).toBeUndefined()
    expect(b2.prepared!.payloadHash).toBe(b1.prepared!.payloadHash)
    const bc2 = home.commitPost({
      botId: 'bot-pk',
      postKey: 'pk-bytes-1',
      payloadHash: b2.prepared!.payloadHash,
      text: 'Bytes gallery',
      widget: b2.prepared!.widget,
    })
    expect(bc2.deduplicated).toBe(true)
    expect(bc2.entry.entryId).toBe(bc1.entry.entryId)
    expect(emitted.length).toBe(changesAfterBytes1)
    expect(readdirSync(outDir).sort()).toEqual(filesAfterFirst)

    const changedBytes = await prepareBotHomePost(
      {
        widget: {
          template: '@native/ui/media-gallery',
          title: 'Rendered bytes',
          data: { items: [{ base64: pngB64Other, mediaType: 'image/png', note: 'Byte item' }] },
        },
      },
      { ...baseCtx, text: 'Bytes gallery', postKey: 'pk-bytes-1' },
    )
    expect(changedBytes.error).toMatch(/postKey pk-bytes-1/)
    expect(readdirSync(outDir).sort()).toEqual(filesAfterFirst)

    const changedText = await prepareBotHomePost(
      { widget: bytesWidget },
      { ...baseCtx, text: 'Different text', postKey: 'pk-bytes-1' },
    )
    expect(changedText.error).toMatch(/postKey pk-bytes-1/)
    expect(readdirSync(outDir).sort()).toEqual(filesAfterFirst)
    const countBefore = emitted.length
    const send = (base64: string) => publishBotHomePost(home, {
      ...baseCtx, postKey: 'concurrent',
      widget: { ...bytesWidget, data: { items: [{ base64, mediaType: 'image/png' }] } },
    })
    const [first, duplicate, conflict] = await Promise.allSettled([send(pngB64), send(pngB64), send(pngB64Other)])
    expect(first).toMatchObject({ status: 'fulfilled', value: { deduplicated: false } })
    expect(duplicate).toMatchObject({ status: 'fulfilled', value: { deduplicated: true } })
    expect(conflict.status).toBe('rejected')
    expect(emitted.length).toBe(countBefore + 1)
    const added = readdirSync(outDir).filter((file) => !filesAfterFirst.includes(file))
    expect(added).toHaveLength(1)
    expect(readFileSync(join(outDir, added[0]!))).toEqual(pngBytes)
    db.close()
  })

  it('Seq 25 #2: enforces source-host isolation, rejects remote/local collisions without local grants, resolves canonical relative paths, and blocks symlink escape', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'superone-source-host-'))
    temps.push(dir)
    const homePath = join(dir, 'bot-home')
    mkdirSync(join(homePath, 'nested'), { recursive: true })
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=',
      'base64',
    )
    const localPic = join(homePath, 'nested/local.png')
    const outsidePic = join(dir, 'outside-secret.png')
    const escapedLink = join(homePath, 'nested/escape.png')
    writeFileSync(localPic, pngBytes)
    writeFileSync(outsidePic, pngBytes)
    symlinkSync(outsidePic, escapedLink)

    saveTemplate(
      { project: homePath },
      { id: 'remote-test-tpl', scope: 'project', title: 'T', code: '<div>hi</div>', layout: 'fixed' },
    )

    const grants = mediaFileGrants()
    const grantAddSpy = vi.spyOn(grants, 'add')
    const remoteCtx = {
      botId: 'bot-remote',
      homeId: botHomeIdFor('bot-remote'),
      environmentId: 'env-mac',
      homePath,
      sessionId: 'remote-sess-1',
    }

    const rArtifactPath = await prepareBotHomePost(
      { artifacts: [{ artifactId: 'a1', kind: 'image', label: 'Collision', path: localPic }] },
      remoteCtx,
    )
    expect(rArtifactPath.error).toMatch(/remote environment/)

    const rFilesPreviewer = await prepareBotHomePost(
      { widget: { template: '@native/ui/files-previewer', data: { files: [{ path: localPic }] } } },
      remoteCtx,
    )
    expect(rFilesPreviewer.error).toMatch(/remote environment/)

    const rMediaGalleryPath = await prepareBotHomePost(
      { widget: { template: '@native/ui/media-gallery', data: { items: [{ path: localPic }] } } },
      remoteCtx,
    )
    expect(rMediaGalleryPath.error).toMatch(/remote environment/)

    const rMediaGalleryBytes = await prepareBotHomePost(
      { widget: { template: '@native/ui/media-gallery', data: { items: [{ base64: pngBytes.toString('base64'), mediaType: 'image/png' }] } } },
      remoteCtx,
    )
    expect(rMediaGalleryBytes.error).toMatch(/remote environment/)

    const rSavedTpl = await prepareBotHomePost(
      { widget: { template: 'remote-test-tpl', data: {} } },
      remoteCtx,
    )
    expect(rSavedTpl.error).toMatch(/remote environment/)

    const rSpoofEnv = await prepareBotHomePost(
      { artifacts: [{ artifactId: 'a2', kind: 'report', label: 'Spoof', environmentId: 'local' }] },
      remoteCtx,
    )
    expect(rSpoofEnv.error).toMatch(/does not match source environment/)

    expect(grantAddSpy).not.toHaveBeenCalled()
    grantAddSpy.mockRestore()

    const localCtx = {
      botId: 'bot-local',
      homeId: botHomeIdFor('bot-local'),
      environmentId: 'local',
      homePath,
      sessionId: 'home-a',
      isAuthorizedDelegatedSession: (parentId: string, targetId: string) =>
        parentId === 'home-a' && targetId === 'work-a1',
    }

    const lSpoofEnv = await prepareBotHomePost(
      { artifacts: [{ artifactId: 'a3', kind: 'report', label: 'Spoof', environmentId: 'env-mac' }] },
      localCtx,
    )
    expect(lSpoofEnv.error).toMatch(/does not match source environment/)

    const lPeerArtifact = await prepareBotHomePost(
      { artifacts: [{ artifactId: 'a4', kind: 'report', label: 'Peer', sessionId: 'home-b' }] },
      localCtx,
    )
    expect(lPeerArtifact.error).toMatch(/not authorized for caller session/)

    const lDelegatedArtifact = await prepareBotHomePost(
      { artifacts: [{ artifactId: 'a5', kind: 'report', label: 'Work', sessionId: 'work-a1' }] },
      localCtx,
    )
    expect(lDelegatedArtifact.error).toBeUndefined()
    expect(lDelegatedArtifact.prepared?.artifacts?.[0]?.sessionId).toBe('work-a1')

    const relGallery = await prepareBotHomePost(
      { widget: { template: '@native/ui/media-gallery', data: { items: [{ path: 'nested/local.png' }] } } },
      localCtx,
    )
    expect(relGallery.error).toBeUndefined()
    const canonicalLocalPic = resolveRealPath(localPic)
    expect(JSON.stringify(relGallery.prepared?.widget?.data)).toContain(canonicalLocalPic)

    const relPreviewer = await prepareBotHomePost(
      { widget: { template: '@native/ui/files-previewer', data: { files: [{ path: 'nested/local.png' }] } } },
      localCtx,
    )
    expect(relPreviewer.error).toBeUndefined()
    expect(JSON.stringify(relPreviewer.prepared?.widget?.data)).toContain(canonicalLocalPic)

    const symlinkGallery = await prepareBotHomePost(
      { widget: { template: '@native/ui/media-gallery', data: { items: [{ path: 'nested/escape.png' }] } } },
      localCtx,
    )
    expect(symlinkGallery.error).toMatch(/outside authorized Bot roots/)

    const symlinkPreviewer = await prepareBotHomePost(
      { widget: { template: '@native/ui/files-previewer', data: { files: [{ path: 'nested/escape.png' }] } } },
      localCtx,
    )
    expect(symlinkPreviewer.error).toMatch(/outside authorized Bot roots/)

    const symlinkArtifact = await prepareBotHomePost(
      { artifacts: [{ artifactId: 'a6', kind: 'image', label: 'Escape', path: 'nested/escape.png' }] },
      localCtx,
    )
    expect(symlinkArtifact.error).toMatch(/outside authorized Bot roots/)
  })
})
