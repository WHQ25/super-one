import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const DIR = dirname(fileURLToPath(import.meta.url))

describe('ToolBlock presenter boundary', () => {
  it('keeps stores, IPC, and Desktop-only renderers in the adapter shell', () => {
    const files = readdirSync(DIR)
      .filter((name) => /\.tsx?$/.test(name) && !name.endsWith('.test.ts') && !name.endsWith('.test.tsx'))
      .sort()
    const hits: string[] = []

    for (const name of files) {
      const source = readFileSync(join(DIR, name), 'utf8')
      if (/from\s+['"]@\//.test(source)) hits.push(`${name}:desktop-alias`)
      if (/from\s+['"](?:zustand|electron)/.test(source)) hits.push(`${name}:desktop-runtime`)
      if (/\bwindow\s*\./.test(source)) hits.push(`${name}:window`)
      if (/\buse(?:ChatStore|ActiveSession|BashOutput|ShareProgress|SettingsStore|AppStore|MiniAppStore)\b/.test(source)) {
        hits.push(`${name}:host-store`)
      }
      if (/from\s+['"].*(?:FileChip|CanvasEditDiff|ToolRendererFrame|StandaloneToolBlock|MiniAppIcon)/.test(source)) {
        hits.push(`${name}:host-renderer`)
      }
    }

    expect(files).toContain('ToolBlockPresenter.tsx')
    expect(hits).toEqual([])
  })
})
