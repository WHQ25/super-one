import { describe, expect, it } from 'vitest'
import type { TFunction } from 'i18next'
import { searchSettingsCatalog } from './settings-catalog'

const t = ((key: string) => key) as unknown as TFunction

describe('searchSettingsCatalog', () => {
  it('matches 1st/2nd/3rd level bilingual settings with exact row/section anchors', () => {
    const themeHits = searchSettingsCatalog('主题', t, { botsEnabled: true, computerUseSupported: true })
    expect(themeHits.some((h) => h.tab === 'appearance' && h.sectionId === 'theme')).toBe(true)

    const vimHits = searchSettingsCatalog('vim', t, { botsEnabled: true, computerUseSupported: true })
    expect(vimHits.some((h) => h.tab === 'editor' && h.sectionId === 'editor-vim-mode')).toBe(true)

    const glassHits = searchSettingsCatalog('毛玻璃', t, { botsEnabled: true, computerUseSupported: true })
    expect(glassHits.some((h) => h.tab === 'appearance' && h.sectionId === 'appearance-liquid-glass')).toBe(true)

    const cdpHits = searchSettingsCatalog('cdp', t, { botsEnabled: true, computerUseSupported: true })
    expect(cdpHits.some((h) => h.tab === 'browser' && h.sectionId === 'browser-cdp')).toBe(true)

    const mcpHits = searchSettingsCatalog('mcp', t, { botsEnabled: true, computerUseSupported: true })
    expect(mcpHits[0]?.tab).toBe('mcp')

    const notifHits = searchSettingsCatalog('通知', t, { botsEnabled: true, computerUseSupported: true })
    expect(notifHits.some((h) => h.tab === 'app-settings' && h.sectionId === 'notifications')).toBe(true)
  })

  it('shows multi-level settings when browsing the Settings scope with empty query', () => {
    const browseAll = searchSettingsCatalog('', t, { botsEnabled: true, computerUseSupported: true, limit: 40 })
    expect(browseAll.some((h) => h.parentLabel != null)).toBe(true)
    expect(browseAll.length).toBeGreaterThan(20)
  })

  it('hides Bots and Computer Use entries when disabled or unsupported', () => {
    const withoutBots = searchSettingsCatalog('bot', t, { botsEnabled: false, computerUseSupported: true })
    expect(withoutBots.some((h) => h.tab === 'bots')).toBe(false)

    const withBots = searchSettingsCatalog('bot', t, { botsEnabled: true, computerUseSupported: true })
    expect(withBots.some((h) => h.tab === 'bots')).toBe(true)

    const withoutCu = searchSettingsCatalog('accessibility', t, { botsEnabled: true, computerUseSupported: false })
    expect(withoutCu.some((h) => h.tab === 'computer-use')).toBe(false)
  })
})
