import { describe, it, expect } from 'vitest'
import { getBrowserOp, browserVerbKey, isReadBrowserOp, browserInputSummary, parseBrowserResult, parseListDownloadsResult } from '@superone/chat-view/presenters/browser-tool-display'

describe('getBrowserOp', () => {
  it('strips the browser_ prefix for known ops', () => {
    expect(getBrowserOp('browser_click')).toBe('click')
    expect(getBrowserOp('browser_wait_for')).toBe('wait_for')
    expect(getBrowserOp('browser_tools_list')).toBe('tools_list')
    expect(getBrowserOp('browser_tools_call')).toBe('tools_call')
  })

  it('recognizes the CDP-only ops', () => {
    expect(getBrowserOp('browser_network_start')).toBe('network_start')
    expect(getBrowserOp('browser_network_stop')).toBe('network_stop')
    expect(getBrowserOp('browser_network_wait')).toBe('network_wait')
    expect(getBrowserOp('browser_cookies')).toBe('cookies')
    expect(getBrowserOp('browser_upload_file')).toBe('upload_file')
    expect(getBrowserOp('browser_download')).toBe('download')
    expect(getBrowserOp('browser_list_downloads')).toBe('list_downloads')
    expect(getBrowserOp('browser_emulate')).toBe('emulate')
    expect(getBrowserOp('browser_mock')).toBe('mock')
    expect(getBrowserOp('browser_action_list')).toBe('action_list')
    expect(getBrowserOp('browser_action_save')).toBe('action_save')
    expect(getBrowserOp('browser_action_do')).toBe('action_do')
  })

  it('returns null for non-browser superone tools and unknown ops', () => {
    expect(getBrowserOp('widget_show')).toBeNull()
    expect(getBrowserOp('miniapp_dev_setup')).toBeNull()
    expect(getBrowserOp('browser_teleport')).toBeNull()
  })

  it('resolves compact dispatcher names through action/type args', () => {
    expect(getBrowserOp('browser_act', { actions: [{ type: 'type', text: 'hi' }] })).toBe('type')
    expect(getBrowserOp('browser_act', { actions: [{ type: 'upload', files: ['/a'] }] })).toBe('upload_file')
    // Partial input while the call streams in: stay on the single-action default so a
    // plain click does not flip verbs once `actions` finishes arriving.
    expect(getBrowserOp('browser_act', {})).toBe('click')
    expect(getBrowserOp('browser_act', { actions: [] })).toBe('click')
    expect(getBrowserOp('browser_network', { action: 'body' })).toBe('network_body')
    expect(getBrowserOp('browser_network', { action: 'emulate', preset: 'mobile' })).toBe('resize')
    expect(getBrowserOp('browser_action', { action: 'do' })).toBe('action_do')
    expect(getBrowserOp('browser_tabs', { action: 'navigate', url: 'https://x.test' })).toBe('navigate')
    expect(getBrowserOp('browser_query', { op: 'inspect', selector: '#x' })).toBe('inspect')
    expect(getBrowserOp('browser_snapshot', { include: ['screenshot'] })).toBe('screenshot')
  })
})

describe('browserVerbKey', () => {
  it('camelCases multi-word ops and leaves others intact', () => {
    expect(browserVerbKey('wait_for')).toBe('waitFor')
    expect(browserVerbKey('upload_file')).toBe('uploadFile')
    expect(browserVerbKey('network_start')).toBe('networkStart')
    expect(browserVerbKey('network_stop')).toBe('networkStop')
    expect(browserVerbKey('network_wait')).toBe('networkWait')
    expect(browserVerbKey('list_downloads')).toBe('listDownloads')
    expect(browserVerbKey('download')).toBe('download')
    expect(browserVerbKey('snapshot')).toBe('snapshot')
    expect(browserVerbKey('action_list')).toBe('actionList')
    expect(browserVerbKey('action_save')).toBe('actionSave')
    expect(browserVerbKey('action_do')).toBe('actionDo')
    expect(browserVerbKey('tools_list')).toBe('toolsList')
    expect(browserVerbKey('tools_call')).toBe('toolsCall')
  })

  it('returns progressive keys when streaming', () => {
    expect(browserVerbKey('navigate', true)).toBe('navigating')
    expect(browserVerbKey('wait_for', true)).toBe('waitingFor')
    expect(browserVerbKey('upload_file', true)).toBe('uploadingFile')
    expect(browserVerbKey('network_start', true)).toBe('recordingNetwork')
    expect(browserVerbKey('list_downloads', true)).toBe('listingDownloads')
    expect(browserVerbKey('download', true)).toBe('downloading')
    expect(browserVerbKey('action_list', true)).toBe('listingActions')
    expect(browserVerbKey('action_save', true)).toBe('savingAction')
    expect(browserVerbKey('action_do', true)).toBe('doingAction')
    expect(browserVerbKey('tools_list', true)).toBe('listingPageTools')
    expect(browserVerbKey('tools_call', true)).toBe('callingPageTool')
  })
})

describe('isReadBrowserOp', () => {
  it('marks inspection ops as read-only and actions as not', () => {
    expect(isReadBrowserOp('snapshot')).toBe(true)
    expect(isReadBrowserOp('evaluate')).toBe(true)
    expect(isReadBrowserOp('network_stop')).toBe(true)
    expect(isReadBrowserOp('network_wait')).toBe(true)
    expect(isReadBrowserOp('cookies')).toBe(true)
    expect(isReadBrowserOp('click')).toBe(false)
    expect(isReadBrowserOp('emulate')).toBe(false)
    expect(isReadBrowserOp('action_list')).toBe(true)
    expect(isReadBrowserOp('tools_list')).toBe(true)
    expect(isReadBrowserOp('tools_call')).toBe(false)
    expect(isReadBrowserOp('action_save')).toBe(false)
    expect(isReadBrowserOp('action_do')).toBe(false)
  })
})

describe('WebMCP display', () => {
  it('summarizes a page-tool call by its page-declared name', () => {
    expect(browserInputSummary('tools_list', {})).toBe('')
    expect(browserInputSummary('tools_call', { name: 'add-todo' })).toBe('add-todo')
  })

  it('treats neutral permission outcomes as denied UI state', () => {
    expect(parseBrowserResult('tools_call', JSON.stringify({
      status: 'denied',
      reason: 'No',
    }), false)).toEqual({ status: 'denied', errorText: 'No' })
    expect(parseBrowserResult('tools_call', JSON.stringify({
      status: 'cancelled',
    }), false)).toEqual({ status: 'denied', errorText: undefined })
  })
})

describe('browserInputSummary', () => {
  it('summarizes navigation by url, port, or history action', () => {
    expect(browserInputSummary('navigate', { url: 'https://example.com/login' })).toBe('example.com/login')
    expect(browserInputSummary('navigate', { port: 3000, path: '/settings' })).toBe('localhost:3000/settings')
    expect(browserInputSummary('navigate', { action: 'back' })).toBe('back')
  })

  it('summarizes clicks by selector, text, or coordinates', () => {
    expect(browserInputSummary('click', { selector: '#submit' })).toBe('#submit')
    expect(browserInputSummary('click', { text: 'Log in' })).toBe('“Log in”')
    expect(browserInputSummary('click', { x: 10, y: 20 })).toBe('(10, 20)')
  })

  it('shows the target and truncated text for typing', () => {
    expect(browserInputSummary('type', { selector: '#email', text: 'hi@a.com' })).toBe('#email ← hi@a.com')
  })

  it('masks secret input by field name or high-entropy value, but leaves ordinary text alone', () => {
    expect(browserInputSummary('type', { selector: '#password', text: 'hunter2' })).toBe('#password ← ••••••')
    expect(browserInputSummary('type', { selector: 'input[name="apiKey"]', text: 'x' })).toBe('input[name="apiKey"] ← ••••••')
    expect(browserInputSummary('type', { text: 'A1b2C3d4E5f6G7h8xy' })).toBe('••••••')
    expect(browserInputSummary('type', { selector: '#search', text: 'hello world' })).toBe('#search ← hello world')
    expect(browserInputSummary('type', { selector: '#spinner-name', text: 'Ada' })).toBe('#spinner-name ← Ada')
  })

  it('joins modifiers for key presses', () => {
    expect(browserInputSummary('press', { key: 'a', modifiers: ['Meta'] })).toBe('Meta+a')
    expect(browserInputSummary('press', { key: 'Enter' })).toBe('Enter')
  })

  it('joins query and wait_for conditions', () => {
    expect(browserInputSummary('query', { role: 'button', text: 'Save' })).toBe('button · “Save”')
    expect(browserInputSummary('wait_for', { selectorGone: '.spinner', urlIncludes: '/done' })).toBe('!.spinner · url:/done')
  })

  it('returns empty for tabs', () => {
    expect(browserInputSummary('tabs', {})).toBe('')
  })

  it('summarizes semantic actions by domain and name', () => {
    expect(browserInputSummary('action_list', { domain: 'github.com' })).toBe('github.com')
    expect(browserInputSummary('action_save', { domain: 'github.com', name: 'create_issue' })).toBe('github.com/create_issue')
    expect(browserInputSummary('action_do', { domain: 'github.com', name: 'create_issue' })).toBe('github.com/create_issue')
  })

  it('summarizes network_start by match and resource types', () => {
    expect(browserInputSummary('network_start', { match: '/api', resourceTypes: ['XHR', 'Fetch'] })).toBe('/api · XHR,Fetch')
    expect(browserInputSummary('network_start', {})).toBe('')
    expect(browserInputSummary('network_stop', { keep: true })).toBe('peek')
  })

  it('summarizes network_wait by url substring', () => {
    expect(browserInputSummary('network_wait', { url: '/search' })).toBe('/search')
  })

  it('summarizes emulate by dimensions or reset, and mock by url or clear', () => {
    expect(browserInputSummary('emulate', { width: 390, height: 844, mobile: true })).toBe('390×844 · mobile')
    expect(browserInputSummary('emulate', { reset: true })).toBe('reset')
    expect(browserInputSummary('mock', { url: '/json' })).toBe('/json')
    expect(browserInputSummary('mock', { clear: true })).toBe('clear')
  })

  it('summarizes upload_file by selector and file count', () => {
    expect(browserInputSummary('upload_file', { selector: '#file', files: ['/a', '/b'] })).toBe('#file ← 2')
  })

  it('summarizes download by url and list_downloads by state', () => {
    expect(browserInputSummary('download', { url: 'https://x.test/a.png' })).toBe('x.test/a.png')
    expect(browserInputSummary('list_downloads', { state: 'completed' })).toBe('completed')
    expect(browserInputSummary('list_downloads', { state: 'all' })).toBe('')
  })

  it('summarizes drag as source → destination across targeting modes', () => {
    expect(browserInputSummary('drag', { from: { selector: '#a' }, to: { selector: '#b' } })).toBe('#a → #b')
    expect(browserInputSummary('drag', { from: { text: 'Card' }, to: { x: 10, y: 20 } })).toBe('“Card” → (10, 20)')
    expect(browserInputSummary('drag', { from: {}, to: { selector: '#b' } })).toBe('? → #b')
  })
})

describe('parseBrowserResult', () => {
  it('reports error when the tool result is flagged as an error', () => {
    const info = parseBrowserResult('click', '[Error] element not found', true)
    expect(info.status).toBe('error')
    expect(info.errorText).toBe('element not found')
  })

  it('reports error when ok is false', () => {
    const info = parseBrowserResult('click', JSON.stringify({ ok: false, error: 'not visible' }), false)
    expect(info.status).toBe('error')
    expect(info.errorText).toBe('not visible')
  })

  it('marks action ops ok on success', () => {
    expect(parseBrowserResult('click', JSON.stringify({ ok: true }), false).status).toBe('ok')
    expect(parseBrowserResult('navigate', JSON.stringify({ url: 'https://x.com' }), false).status).toBe('ok')
  })

  it('counts matches and tabs from the TOON header for read ops but not snapshot', () => {
    expect(parseBrowserResult('snapshot', 'elements[3]{selector}:\n  a\n  b\n  c', false).count).toBeUndefined()
    expect(parseBrowserResult('query', 'matches[1]{selector}:\n  a\ntotal: 7', false).count).toEqual({ kind: 'matches', n: 7 })
    expect(parseBrowserResult('tabs', 'tabs[2]{tab,url}:\n  t0,x\n  t1,y\ncount: 2', false).count).toEqual({ kind: 'tabs', n: 2 })
  })

  it('counts saved semantic actions from list results', () => {
    expect(parseBrowserResult('action_list', JSON.stringify({ count: 3, actions: [] }), false).count).toEqual({ kind: 'actions', n: 3 })
    expect(parseBrowserResult('action_save', JSON.stringify({ ok: true }), false).status).toBe('ok')
    expect(parseBrowserResult('action_do', JSON.stringify({ ok: true, stepsExecuted: 2 }), false).status).toBe('ok')
  })

  it('extracts the saved path for a screenshot and marks it ok', () => {
    const info = parseBrowserResult('screenshot', JSON.stringify({ path: '/tmp/shot.png', width: 800, height: 600 }), false)
    expect(info.status).toBe('ok')
    expect(info.imagePath).toBe('/tmp/shot.png')
  })

  it('extracts a nested screenshot.path when the top-level path is absent', () => {
    const info = parseBrowserResult('screenshot', JSON.stringify({ screenshot: { path: '/tmp/nested.png', width: 800, height: 600 } }), false)
    expect(info.imagePath).toBe('/tmp/nested.png')
  })

  it('extracts a screenshot from a mixed snapshot while keeping the snapshot op', () => {
    const op = getBrowserOp('browser_snapshot', { include: ['meta', 'screenshot'] })!
    expect(op).toBe('snapshot')
    expect(parseBrowserResult(op, JSON.stringify({ screenshot: { path: '/tmp/mixed.png' }, page: 'title: Checkout' }), false))
      .toEqual({ status: 'neutral', imagePath: '/tmp/mixed.png' })
  })

  it('counts network requests and cookies, and marks CDP actions ok', () => {
    expect(parseBrowserResult('network_stop', 'count: 3\nrequests[3]{requestId,method}:\n  a,GET', false).count).toEqual({ kind: 'requests', n: 3 })
    expect(parseBrowserResult('network_start', 'recordingId: r\ncapturing: true', false).status).toBe('ok')
    expect(parseBrowserResult('cookies', 'cookies[2]{name,value}:\n  a,1\n  b,2', false).count).toEqual({ kind: 'cookies', n: 2 })
    expect(parseBrowserResult('emulate', JSON.stringify({ ok: true, reset: false }), false).status).toBe('ok')
    expect(parseBrowserResult('mock', JSON.stringify({ ok: true, mocking: '/json' }), false).status).toBe('ok')
  })

  it('flags a missing element for inspect', () => {
    expect(parseBrowserResult('inspect', JSON.stringify({ exists: false }), false).notFound).toBe(true)
    expect(parseBrowserResult('inspect', JSON.stringify({ exists: true, tag: 'div' }), false).notFound).toBeUndefined()
  })

  it('stays neutral when the result is missing or unparseable', () => {
    expect(parseBrowserResult('snapshot', undefined, false).status).toBe('neutral')
    expect(parseBrowserResult('evaluate', 'not json', false).status).toBe('neutral')
  })
})

describe('parseListDownloadsResult', () => {
  it('returns empty for missing or invalid results', () => {
    expect(parseListDownloadsResult(undefined)).toEqual([])
    expect(parseListDownloadsResult('not json')).toEqual([])
    expect(parseListDownloadsResult(JSON.stringify({ count: 0, downloads: [] }))).toEqual([])
  })

  it('parses download rows with filename, size, state, and url', () => {
    const items = parseListDownloadsResult(JSON.stringify({
      count: 2,
      downloads: [
        { filename: 'a.pdf', path: '/tmp/a.pdf', bytes: 100, state: 'completed', url: 'https://x.test/a.pdf' },
        { filename: 'b.csv', path: '/tmp/b.csv', bytes: 20, state: 'progressing', url: 'https://x.test/b.csv' },
      ],
    }))
    expect(items).toEqual([
      { filename: 'a.pdf', path: '/tmp/a.pdf', bytes: 100, state: 'completed', url: 'https://x.test/a.pdf' },
      { filename: 'b.csv', path: '/tmp/b.csv', bytes: 20, state: 'progressing', url: 'https://x.test/b.csv' },
    ])
  })

  it('falls back to path basename when filename is missing', () => {
    const items = parseListDownloadsResult(JSON.stringify({
      downloads: [{ path: '/tmp/dl/report.pdf', bytes: 1, state: 'completed' }],
    }))
    expect(items[0]?.filename).toBe('report.pdf')
    expect(items[0]?.path).toBe('/tmp/dl/report.pdf')
  })
})

describe('browser_act rendering', () => {
  it('reads a single action from actions[0] instead of the empty top level', () => {
    const click = { actions: [{ type: 'click', selector: '#submit' }] }
    expect(getBrowserOp('browser_act', click)).toBe('click')
    expect(browserInputSummary('click', click)).toBe('#submit')

    const typing = { actions: [{ type: 'type', selector: '#email', text: 'a@b.test' }] }
    expect(getBrowserOp('browser_act', typing)).toBe('type')
    expect(browserInputSummary('type', typing)).toBe('#email \u2190 a@b.test')
  })

  it('masks a secret typed through the batch wrapper, as the flat tool did', () => {
    const p = { actions: [{ type: 'type', selector: '#password', text: 'hunter2hunter2' }] }
    expect(browserInputSummary('type', p)).toBe('#password \u2190 \u2022\u2022\u2022\u2022\u2022\u2022')
  })

  it('renders a multi-action call as its own op listing every step', () => {
    const p = {
      actions: [
        { type: 'type', selector: '#email', text: 'a@b.test' },
        { type: 'click', selector: '#submit' },
      ],
    }
    // Not 'type' \u2014 reporting the first action's verb would claim the call did less than it did.
    expect(getBrowserOp('browser_act', p)).toBe('act')
    expect(browserInputSummary('act', p)).toBe('type #email \u2190 a@b.test \u00b7 click #submit')
    expect(browserVerbKey('act')).toBe('act')
    expect(browserVerbKey('act', true)).toBe('acting')
  })

  it('leaves the batch summary empty while its input is still streaming', () => {
    expect(browserInputSummary('act', {})).toBe('')
  })
})

describe('browser_run', () => {
  it('maps to the run op with goal / answer summaries and status-aware results', () => {
    expect(getBrowserOp('browser_run')).toBe('run')
    expect(browserVerbKey('run')).toBe('run')
    expect(browserVerbKey('run', true)).toBe('running')
    expect(isReadBrowserOp('run')).toBe(true)
    expect(browserInputSummary('run', { goal: 'Create an issue titled Hello' })).toBe('Create an issue titled Hello')
    expect(browserInputSummary('run', { runId: 'r1', answer: { questionId: 'q1', choice: '8' } })).toBe('↩ 8')
    expect(browserInputSummary('run', { runId: 'r1', answer: { questionId: 'q1', abort: true } })).toBe('↩ abort')

    expect(parseBrowserResult('run', JSON.stringify({ status: 'paused', steps: 5 }), false)).toEqual({ status: 'neutral', run: { status: 'paused', steps: 5 } })
    expect(parseBrowserResult('run', JSON.stringify({ status: 'done', steps: 7 }), false)).toEqual({ status: 'ok', run: { status: 'done', steps: 7 } })
    expect(parseBrowserResult('run', '[Error] disabled', true).status).toBe('error')
  })
})
