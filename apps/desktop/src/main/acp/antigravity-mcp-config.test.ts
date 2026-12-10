import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ default: { warn: vi.fn() } }))

import {
  removeLegacyAntigravitySuperoneMcp,
  resolveAntigravityGlobalMcpConfigPath,
} from './antigravity-mcp-config'

const tempDirs: string[] = []

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'superone-agy-mcp-'))
  tempDirs.push(dir)
  return dir
}

function writeConfig(configPath: string, content: string): void {
  mkdirSync(join(configPath, '..'), { recursive: true })
  writeFileSync(configPath, content, 'utf8')
}

const legacy = (variant: string) => ({
  command: '/app/Electron',
  args: ['/app/out/main/superone-mcp-stdio-bridge.js'],
  env: { ELECTRON_RUN_AS_NODE: '1', SUPERONE_MCP_EXPECTED_VARIANT: variant },
})

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('removeLegacyAntigravitySuperoneMcp', () => {
  it('drops every entry SuperOne wrote and keeps user servers and settings', () => {
    const home = makeTempHome()
    const configPath = resolveAntigravityGlobalMcpConfigPath(home)
    writeConfig(configPath, JSON.stringify({
      mcpServers: {
        github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] },
        superone: legacy('stable'),
        'superone-alpha': legacy('alpha'),
        'superone-dev': legacy('dev'),
        'superone-notes': { command: 'notes-mcp', env: { TOKEN: 'x' } },
      },
      otherSetting: true,
    }))

    removeLegacyAntigravitySuperoneMcp(null, home)

    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({
      mcpServers: {
        github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] },
        'superone-notes': { command: 'notes-mcp', env: { TOKEN: 'x' } },
      },
      otherSetting: true,
    })
  })

  it('cleans the account gemini dir when one is given', () => {
    const home = makeTempHome()
    const geminiDir = join(home, 'profile')
    const configPath = resolveAntigravityGlobalMcpConfigPath(home, geminiDir)
    expect(configPath).toBe(join(geminiDir, 'config', 'mcp_config.json'))
    writeConfig(configPath, JSON.stringify({ mcpServers: { 'superone-alpha': legacy('alpha') } }))

    removeLegacyAntigravitySuperoneMcp(geminiDir, home)

    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({ mcpServers: {} })
  })

  it('leaves files without legacy entries or with invalid JSON untouched', () => {
    const home = makeTempHome()
    const configPath = resolveAntigravityGlobalMcpConfigPath(home)
    const untouched = '{"mcpServers":{"github":{"command":"gh"}}}'
    writeConfig(configPath, untouched)
    removeLegacyAntigravitySuperoneMcp(null, home)
    expect(readFileSync(configPath, 'utf8')).toBe(untouched)

    writeConfig(configPath, '{ invalid json')
    removeLegacyAntigravitySuperoneMcp(null, home)
    expect(readFileSync(configPath, 'utf8')).toBe('{ invalid json')
  })

  it('does nothing when the config file does not exist', () => {
    expect(() => removeLegacyAntigravitySuperoneMcp(null, makeTempHome())).not.toThrow()
  })
})
