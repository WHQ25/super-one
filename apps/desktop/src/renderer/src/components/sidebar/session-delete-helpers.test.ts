import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { resources } from '@superone/shared/i18n'
import { getDeleteSessionRecovery, type SessionProvider } from './session-delete-helpers'
import { SessionDeleteDescription } from './SessionDeleteDescription'

describe('getDeleteSessionRecovery', () => {
  it.each([
    ['claude', 'Claude Code CLI', 'claude --resume session-1'],
    ['codex', 'Codex CLI', 'codex resume session-1'],
    ['opencode', 'OpenCode CLI', 'opencode -s session-1'],
  ] as const)('returns the %s CLI recovery command', (provider, displayName, resumeCommand) => {
    expect(getDeleteSessionRecovery(provider, 'session-1')).toEqual({ kind: 'cli', displayName, resumeCommand })
  })

  it.each([
    ['dsh', 'DeepSeek Harness'],
    ['acp-antigravity', 'Antigravity'],
    ['acp-grok', 'Grok'],
    ['cursor', 'Cursor'],
  ] as const)('returns app recovery without commands for %s', (provider, displayName) => {
    expect(getDeleteSessionRecovery(provider, 'session-1')).toEqual({ kind: 'app', displayName })
  })
})

describe('session deletion description', () => {
  it.each(['en', 'zh'])('only renders executable recovery blocks in %s', (lng) => {
    const i18n = createInstance()
    void i18n.init({ resources, lng, initAsync: false, interpolation: { escapeValue: false } })
    for (const provider of ['claude', 'codex', 'opencode', 'dsh', 'acp-antigravity', 'acp-grok', 'cursor'] satisfies SessionProvider[]) {
      const recovery = getDeleteSessionRecovery(provider, 'session-1')
      const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n },
        createElement(SessionDeleteDescription, { title: 'Review', folderPath: '/project', recovery })))
      expect(html).toContain(recovery.displayName)
      if (recovery.resumeCommand) {
        expect(html.match(/<code/g)).toHaveLength(2)
        expect(html).toContain(recovery.resumeCommand)
        expect(html).toContain('cd /project')
      } else {
        expect(html).not.toContain('<code')
        expect(html).not.toContain('session-1')
        expect(html).not.toContain('cd /project')
        expect(html).not.toContain('Claude Code CLI')
        expect(html).toContain(lng === 'zh' ? '原会话仍可在' : 'the original session remains available')
        expect(html).toContain(lng === 'zh' ? '关联或同步' : 'linked or synced')
      }
    }
  })
})
