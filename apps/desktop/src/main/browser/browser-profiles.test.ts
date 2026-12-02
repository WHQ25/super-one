import { beforeEach, describe, expect, it, vi } from 'vitest'

const RAW_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) SuperOne/0.87.0 Chrome/136.0.0.0 Electron/44.9.3 Safari/537.36'

const settingsMock = vi.hoisted(() => ({
  browserUserAgentPreset: 'superone' as 'superone' | 'chrome' | 'safari' | 'mobile' | 'custom',
  browserUserAgentCustom: '',
  browserProfiles: [
    { id: 'default', name: 'Default', shareWithAgent: true },
    { id: 'work', name: 'Work', shareWithAgent: false, userAgentPreset: 'mobile' as const },
  ],
}))

vi.mock('../app-settings-service', () => ({
  readAppSettings: vi.fn(() => settingsMock),
  onAppSettingsSaved: vi.fn(() => () => {}),
}))

const electronMock = vi.hoisted(() => {
  const sessions = new Map<string, { ua: string; getUserAgent: () => string; setUserAgent: (ua: string) => void }>()
  return {
    getName: vi.fn(() => 'SuperOne'),
    fromPartition: vi.fn((partition: string) => {
      let ses = sessions.get(partition)
      if (!ses) {
        ses = {
          ua: RAW_UA,
          getUserAgent: vi.fn(() => ses!.ua),
          setUserAgent: vi.fn((next: string) => {
            ses!.ua = next
          }),
        }
        sessions.set(partition, ses)
      }
      return ses
    }),
    getSession: (partition: string) => sessions.get(partition),
  }
})

vi.mock('electron', () => ({
  app: {
    getName: electronMock.getName,
    getPath: vi.fn(() => '/tmp'),
  },
  session: {
    fromPartition: electronMock.fromPartition,
  },
}))

import {
  ensureBrowserPartition,
  resolveUserAgentForPreset,
  sanitizeBrowserUserAgent,
  stripElectronFromUserAgent,
  syncAllBrowserProfileUserAgents,
} from './browser-profiles'

describe('User-Agent helpers', () => {
  it('strips only Electron for superone default UA', () => {
    expect(stripElectronFromUserAgent(RAW_UA)).toBe(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) SuperOne/0.87.0 Chrome/136.0.0.0 Safari/537.36',
    )
  })

  it('strips Electron and app name tokens for pure Chrome UA', () => {
    expect(sanitizeBrowserUserAgent(RAW_UA, 'SuperOne')).toBe(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
    )
  })

  it('handles app names with spaces', () => {
    const raw =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) SuperOneDev/0.0.0 Chrome/136.0.0.0 Electron/44.9.3 Safari/537.36'
    expect(sanitizeBrowserUserAgent(raw, 'SuperOne Dev')).toBe(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
    )
  })
})

describe('resolveUserAgentForPreset', () => {
  it('supports superone, chrome, safari, mobile, and custom presets', () => {
    const superone = resolveUserAgentForPreset(RAW_UA, 'superone', '', 'SuperOne')
    expect(superone).toContain('SuperOne/0.87.0')
    expect(superone).not.toContain('Electron')

    const chrome = resolveUserAgentForPreset(RAW_UA, 'chrome', '', 'SuperOne')
    expect(chrome).not.toContain('SuperOne')
    expect(chrome).not.toContain('Electron')

    expect(resolveUserAgentForPreset(RAW_UA, 'safari')).toContain('Safari/605.1.15')
    expect(resolveUserAgentForPreset(RAW_UA, 'mobile')).toContain('iPhone')
    expect(resolveUserAgentForPreset(RAW_UA, 'custom', 'MyAgent/1.0')).toBe('MyAgent/1.0')
  })
})

describe('ensureBrowserPartition and syncAllBrowserProfileUserAgents', () => {
  beforeEach(() => {
    settingsMock.browserUserAgentPreset = 'superone'
    settingsMock.browserUserAgentCustom = ''
  })

  it('applies SuperOne UA by default and respects profile override', () => {
    const defaultSes = ensureBrowserPartition('persist:browser') as unknown as { ua: string; setUserAgent: ReturnType<typeof vi.fn> }
    ensureBrowserPartition('persist:browser')
    expect(defaultSes.setUserAgent).toHaveBeenCalledTimes(1)
    expect(defaultSes.ua).toContain('SuperOne/0.87.0')
    expect(defaultSes.ua).not.toContain('Electron')

    const workSes = ensureBrowserPartition('persist:browser-work') as unknown as { ua: string }
    expect(workSes.ua).toContain('iPhone')

    syncAllBrowserProfileUserAgents({
      browserUserAgentPreset: 'custom',
      browserUserAgentCustom: 'GlobalCustom/2.0',
      browserProfiles: settingsMock.browserProfiles,
    })
    expect(defaultSes.ua).toBe('GlobalCustom/2.0')
    expect(workSes.ua).toContain('iPhone')

    syncAllBrowserProfileUserAgents({
      browserUserAgentPreset: 'chrome',
      browserUserAgentCustom: '',
      browserProfiles: settingsMock.browserProfiles,
    })
    expect(defaultSes.ua).not.toContain('SuperOne')
    expect(defaultSes.ua).not.toContain('Electron')
  })
})
