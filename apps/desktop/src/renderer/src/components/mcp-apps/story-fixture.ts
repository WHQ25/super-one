import { mcpAppMessagePreview } from '@superone/shared/mcp-apps-content'
import type { McpUiResourceMeta, ToolAppAttachment } from '@superone/shared/mcp-apps'
import type { McpAppDesktopApi } from '../../lib/mcp-apps/desktop-executor'
import viewHtml from '../../../../test/fixtures/mcp-apps/fixture-view.html?raw'

/** Bits & Bolts' real icon: one hard-coded dark stroke, tinted to the theme. */
export const CAD_ICON = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="none" stroke="#27272a" stroke-width="3" stroke-linejoin="round" d="M9.5 4.75h13L29 16l-6.5 11.25h-13L3 16zM13 10.8h6l3 5.2-3 5.2h-6L10 16z"/></svg>')
/** A two-colour logo, shown as the image it is. */
export const TRACKER_ICON = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#2563eb"/><path d="M4 8h8" stroke="#fff" stroke-width="2"/></svg>')

export type McpAppStoryState = 'live' | 'loading' | 'inactive' | 'offline' | 'missing' | 'approval' | 'auth' | 'error' | 'unknown' | 'revoked' | 'long'
export function createMcpAppStoryFixture(state: McpAppStoryState = 'live', { topRightControl = false, meta = {} }: { topRightControl?: boolean; meta?: McpUiResourceMeta } = {}) {
  let active = !['inactive', 'offline', 'missing'].includes(state), authenticated = state !== 'auth', registrations = 0, url = ''
  const listeners = new Set<(value: { url: string }) => void>()
  const result = (page = 1) => ({ content: [{ type: 'text', text: `page ${page}` }], structuredContent: { page, pageCount: 4, items: Array.from({ length: state === 'long' ? 60 : 4 }, (_, n) => `Item ${page}-${n + 1} · A useful result with a longer description`) }, _meta: { private: 'View only' } })
  const app: ToolAppAttachment = { appInstanceId: 'storybook-view', binding: { node: 'local', session: 'storybook-session', server: 'MCP Apps Fixture', configGeneration: 1, configFingerprint: 'fixture' }, origin: { providerSessionId: 'storybook-thread' }, resourceUri: 'ui://fixture/view', resource: { hash: 'fixture-hash', meta }, presentation: { toolTitle: state === 'long' ? 'Browse the engineering library with a very long descriptive tool title' : 'Browse library', serverTitle: 'Fixture CAD', icons: [{ src: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"%3E%3Cpath fill="%230ea5e9" d="M2 2h16v16H2z"/%3E%3C/svg%3E' }] }, status: 'result', toolInput: { page: 1 }, toolResult: result() }
  const api: McpAppDesktopApi = {
    async mcpAppRegister() {
      if (state === 'loading') return new Promise(() => {})
      if (!authenticated) return { ok: false, error: { code: 'auth_required', message: 'Sign in to the fixture server to connect.' } }
      if (state === 'error' && registrations++ === 0) return { ok: false, error: { code: 'not_connected', message: 'The fixture server is unavailable.' } }
      if (state === 'missing' && !active) return { ok: true, value: { state: 'inactive' } }
      let html = viewHtml
      if (topRightControl) html = html.replace('<button id="fullscreen">Fullscreen</button>', '<button id="fullscreen" style="position:fixed;top:8px;right:8px">Expand</button>')
      if (['approval', 'unknown'].includes(state)) html = html.replace("log('initialized')", "log('initialized'); document.getElementById('" + (state === 'approval' ? 'ask' : 'next') + "').click()")
      url = 'data:text/html;base64,' + btoa(String.fromCharCode(...new TextEncoder().encode(html)))
      return { ok: true, value: { state: 'ready', document: { id: crypto.randomUUID(), url, origin: 'null', appInstanceId: app.appInstanceId }, active, meta } }
    },
    async mcpAppRequest(_project, _session, request) {
      if (request.operation === 'updateModelContext') return { ok: true, value: { ...request.context, updateId: 'story-update' } }
      // A restored View whose server is gone keeps only its snapshot.
      if (request.operation === 'activate' && state === 'offline') return { ok: false, error: { code: 'not_connected', message: 'The fixture server is unavailable.' } }
      if (request.operation === 'activate') { active = true; return { ok: true, value: {} } }
      if (request.operation === 'callTool' && state === 'unknown') return { ok: true, value: { outcome: 'unknown_outcome', result: { isError: true, content: [{ type: 'text', text: 'Server disconnected after dispatch' }] } } }
      if (!request.approval && request.operation === 'sendMessage') return { ok: false, error: { code: 'approval_required', challenge: 'storybook-challenge', prompt: { kind: 'sendMessage', server: app.binding.server, ...mcpAppMessagePreview(request.params, app.binding.server) } } }
      return { ok: true, value: request.operation === 'callTool' ? { outcome: 'completed', result: result(Number(request.args.page ?? 2)) } : {} }
    },
    async mcpAppsAuthenticate() { authenticated = true; return { ok: true, value: null } },
    async mcpAppRelease() {}, async mcpAppCancel() {},
    onMcpAppDocumentRevoked(callback) { listeners.add(callback); return () => { listeners.delete(callback) } },
  }
  return { app, api, revoke: () => listeners.forEach(callback => callback({ url })) }
}
