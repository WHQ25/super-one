import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import log from '../logger'
import { SUPERONE_MCP_EXPECTED_VARIANT_ENV } from '../mcp/superone-mcp-stdio-env'

export function resolveAntigravityGlobalMcpConfigPath(
  homeDir = homedir(),
  geminiDir?: string | null,
): string {
  if (geminiDir) return join(geminiDir, 'config', 'mcp_config.json')
  return join(homeDir, '.gemini', 'config', 'mcp_config.json')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isLegacySuperoneEntry(name: string, entry: unknown): boolean {
  if (name !== 'superone' && !name.startsWith('superone-')) return false
  return isRecord(entry) && isRecord(entry.env) && SUPERONE_MCP_EXPECTED_VARIANT_ENV in entry.env
}

/**
 * Before agy 1.5.26 SuperOne registered itself in agy's global `mcp_config.json`
 * (one entry per variant, tagged with `SUPERONE_MCP_EXPECTED_VARIANT`). It now
 * sends `superone` in `session/new`; per the 1.5.26 release notes agy keeps a
 * session server from hiding a same-named global one, so drop every entry
 * SuperOne wrote. User entries and unreadable files are left alone.
 */
export function removeLegacyAntigravitySuperoneMcp(
  geminiDir?: string | null,
  homeDir = homedir(),
): void {
  const configPath = resolveAntigravityGlobalMcpConfigPath(homeDir, geminiDir)
  if (!existsSync(configPath)) return
  let root: unknown
  try {
    root = JSON.parse(readFileSync(configPath, 'utf8'))
  } catch {
    return
  }
  if (!isRecord(root) || !isRecord(root.mcpServers)) return
  const servers = Object.entries(root.mcpServers)
  const kept = servers.filter(([name, entry]) => !isLegacySuperoneEntry(name, entry))
  if (kept.length === servers.length) return
  try {
    writeFileSync(configPath, `${JSON.stringify({ ...root, mcpServers: Object.fromEntries(kept) }, null, 2)}\n`, 'utf8')
  } catch (err) {
    log.warn('[antigravity-mcp-config] failed to remove legacy SuperOne entries from %s:', configPath, err)
  }
}
