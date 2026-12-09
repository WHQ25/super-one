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
    name: 'browser evaluate',
    toolName: tool('browser_evaluate'),
    input: { expression: 'document.title', description: 'Read the title' },
    summary: JSON.stringify({ ok: true, value: 'Private page title' }),
    secret: 'Private page title',
  },
  {
    name: 'browser network capture stopped',
    toolName: tool('browser_network'),
    input: { action: 'stop', description: 'Collect the API calls' },
    summary: 'requests[2]{url,status}:\n  https://private.example/api/a,200\n  https://private.example/api/b,404',
    secret: 'private.example',
  },
  {
    name: 'browser wait that timed out',
    toolName: tool('browser_wait_for'),
    input: { selector: '#done', description: 'Wait for the save' },
    summary: JSON.stringify({ ok: false, error: 'Timed out waiting for #done', snapshot: 'Private page outline' }),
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
    name: 'device boot of a running device',
    toolName: tool('device_boot'),
    input: { device: 'iPhone 17 Pro', description: 'Start the simulator' },
    summary: JSON.stringify({ device: { id: 'a', name: 'iPhone 17 Pro', runtime: 'iOS 26' }, alreadyRunning: true, note: 'Private boot note' }),
    secret: 'Private boot note',
  },
  {
    name: 'device configure',
    toolName: tool('device_configure'),
    input: { orientation: 'landscape-left', description: 'Turn the phone' },
    summary: JSON.stringify({ orientation: 'landscape-left', applied: ['Private setting'] }),
    secret: 'Private setting',
  },
  {
    name: 'device query',
    toolName: tool('device_query'),
    input: { text: 'Sign in', description: 'Find the sign-in button' },
    summary: JSON.stringify({ matches: 2, elements: [{ ref: 'e1', text: 'Private account name' }] }),
    secret: 'Private account name',
  },
  {
    name: 'device snapshot with an image',
    toolName: tool('device_snapshot'),
    input: { mode: 'visual', description: 'Look at the home screen' },
    summary: JSON.stringify({ device: 'iPhone 17 Pro', orientation: 'landscape-right', truncated: true, image: { path: '/sync/s/device.png', mimeType: 'image/png' }, tree: 'Private element tree' }),
    secret: 'Private element tree',
  },
  {
    name: 'device wait that timed out',
    toolName: tool('device_wait_for'),
    input: { text: 'Welcome', description: 'Wait for the welcome screen' },
    summary: JSON.stringify({ status: 'timeout', waitedMs: 5000, elements: [{ text: 'Private screen text' }] }),
    secret: 'Private screen text',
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
    name: 'terminal act',
    toolName: tool('terminal_act'),
    input: { tab: 't1', actions: [{ type: 'type', text: 'npm init' }, { type: 'key', key: 'Enter' }] },
    summary: JSON.stringify({ status: 'ok', tab: 't1', screen: ['$ npm init', 'Private prompt line'] }),
    secret: 'Private prompt line',
  },
  {
    name: 'terminal wait that timed out',
    toolName: tool('terminal_wait_for'),
    input: { tab: 't1', text: 'ready' },
    summary: JSON.stringify({ status: 'timeout', reason: 'The text did not appear', scrollback: 'Private log line' }),
    secret: 'Private log line',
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
    name: 'collaboration requested',
    toolName: tool('session_collab_request'),
    input: { launches: [{ launchId: 'review' }, { launchId: 'test' }] },
    summary: JSON.stringify({ status: 'approved', launches: [{ launchId: 'review', title: 'Reviewer', config: { cwd: '/private/cwd' } }, { launchId: 'test', name: 'Tester' }] }),
    secret: '/private/cwd',
  },
  {
    name: 'collaboration detached with unread mail',
    toolName: tool('session_collab_detach'),
    input: { sessionId: 'peer-1' },
    summary: JSON.stringify({ status: 'detached', title: 'Reviewer', sessionId: 'peer-1', messages: [{ content: 'Private unread note' }] }),
    secret: 'Private unread note',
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
