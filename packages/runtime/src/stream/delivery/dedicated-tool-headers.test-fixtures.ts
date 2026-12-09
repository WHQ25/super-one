/**
 * Completed SuperOne calls whose rows paint from a collapsed header
 * (`dedicated-tool-headers.ts`). `secret` names body text the header must
 * leave behind `remoteDetail`. Shared by the projection test and the desktop
 * test that compares each header row with the row of the full result.
 */
export interface DedicatedHeaderFixture {
  name: string
  toolName: string
  input: Record<string, unknown>
  summary: string
  isError?: boolean
  secret?: string
}

const tool = (bare: string) => `mcp__superone__${bare}`

export const DEDICATED_HEADER_FIXTURES: DedicatedHeaderFixture[] = [
  {
    name: 'browser tab list',
    toolName: tool('browser_tabs'),
    input: { action: 'list', description: 'List open tabs' },
    summary: 'tabs[2]{id,title,url}:\n  t1,Private page,https://private.example/a\n  t2,Other,https://other.example',
    secret: 'private.example',
  },
  {
    name: 'browser tab close',
    toolName: tool('browser_tabs'),
    input: { action: 'close', tabIds: ['t1'], description: 'Close the stale tab' },
    summary: JSON.stringify({ ok: true, closed: [{ tabId: 't1', url: 'https://private.example/a' }] }),
    secret: 'private.example',
  },
  {
    name: 'browser query',
    toolName: tool('browser_query'),
    input: { selector: '#menu', description: 'Find the menu' },
    summary: 'total: 1\nmatches[1]{ref,text}:\n  e1,Private menu text',
    secret: 'Private menu text',
  },
  {
    name: 'browser click with a recording',
    toolName: tool('browser_act'),
    input: { actions: [{ type: 'click', ref: 'e1' }], description: 'Open the drawer' },
    summary: JSON.stringify({ ok: true, executed: [{ type: 'click', text: 'Private button' }], recording: { savedPath: '/sync/s/rec.webm', mimeType: 'video/webm', durationMs: 1200 } }),
    secret: 'Private button',
  },
  {
    name: 'browser click that failed',
    toolName: tool('browser_act'),
    input: { actions: [{ type: 'click', ref: 'e9' }], description: 'Click the missing button' },
    summary: '[Error] Browser automation \'act\' timed out after 30000ms',
    isError: true,
  },
  {
    name: 'browser snapshot with a screenshot',
    toolName: tool('browser_snapshot'),
    input: { include: ['page', 'screenshot'], description: 'Look at the page' },
    summary: JSON.stringify({ screenshot: { path: '/sync/s/shot.png', width: 800, height: 600 }, page: 'Private page outline' }),
    secret: 'Private page outline',
  },
  {
    name: 'device list',
    toolName: tool('device_list'),
    input: { description: 'Find a simulator' },
    summary: JSON.stringify({ running: [{ id: 'a', name: 'iPhone 17 Pro', runtime: 'iOS 26', running: true }], recent: [{ id: 'b', name: 'Pixel 9', runtime: 'Android 16' }] }),
  },
  {
    name: 'device release',
    toolName: tool('device_release'),
    input: { description: 'Release the simulator', shutdown: true },
    summary: JSON.stringify({ device: { id: 'b', name: 'Pixel 9', runtime: 'Android 16' }, outcome: 'shutdown', note: 'Private note' }),
    secret: 'Private note',
  },
  {
    name: 'device act that did not take',
    toolName: tool('device_act'),
    input: { actions: [{ type: 'swipe' }], description: 'Open the app drawer' },
    summary: JSON.stringify({ outcome: 'didnt', reason: 'The drawer stayed closed', settled: false, elements: [{ text: 'Private label' }] }),
    secret: 'Private label',
  },
  {
    name: 'device that refused control',
    toolName: tool('device_request_control'),
    input: { description: 'Take the simulator' },
    summary: '[Error] DECLINED: The user kept the device',
    isError: true,
  },
  {
    name: 'terminal snapshot',
    toolName: tool('terminal_snapshot'),
    input: { tab: 't1', description: 'Read the build output' },
    summary: JSON.stringify({ status: 'ok', tab: 't1', screen: ['$ make', 'Private build line'] }),
    secret: 'Private build line',
  },
  {
    name: 'terminal close',
    toolName: tool('terminal_tabs'),
    input: { action: 'close', tab: 't1' },
    summary: JSON.stringify({ status: 'ok', closed: ['t1'] }),
  },
  {
    name: 'collaboration message sent',
    toolName: tool('session_collab_send'),
    input: { content: 'Please review the fix' },
    summary: JSON.stringify({ status: 'sent', to: { title: 'Reviewer', sessionId: 'peer-1' }, delivered: 'Private delivery note' }),
    secret: 'Private delivery note',
  },
  {
    name: 'collaboration messages retrieved',
    toolName: tool('session_collab_retrieve'),
    input: {},
    summary: JSON.stringify({ status: 'ok', messages: [{ from: { title: 'Reviewer', sessionId: 'peer-1' }, content: 'Private review verdict' }], remaining: 2 }),
    secret: 'Private review verdict',
  },
  {
    name: 'collaboration session started',
    toolName: tool('session_collab_start'),
    input: { task: 'Fix the dialog' },
    summary: JSON.stringify({ status: 'started', title: 'Fix the dialog', sessionId: 'peer-2', config: { model: 'private-model', cwd: '/private/cwd' } }),
    secret: '/private/cwd',
  },
  {
    name: 'session read page',
    toolName: tool('session_read'),
    input: { sessionId: 'other', view: 'user' },
    summary: 'title: Bot integration plan · 9 messages\npage: 1\n\nPrivate transcript text',
    secret: 'Private transcript text',
  },
  {
    name: 'session read that failed',
    toolName: tool('session_read'),
    input: { sessionId: 'gone', view: 'meta' },
    summary: JSON.stringify({ status: 'error', message: 'Session not found' }),
    isError: true,
  },
]
