import type { MiniAppEntry, MiniAppToolDefinition } from '@superone/shared/miniapp-types'

export interface AuthorizedAppRecord {
  appId: string
  projectId: string | null
  projectDir: string
  entry: MiniAppEntry
}

export class MiniAppAuthorizationRegistry {
  private readonly bySession = new Map<string, Map<string, AuthorizedAppRecord>>()

  grant(sessionId: string, record: AuthorizedAppRecord): void {
    let map = this.bySession.get(sessionId)
    if (!map) {
      map = new Map()
      this.bySession.set(sessionId, map)
    }
    map.set(record.appId, record)
  }

  revoke(sessionId: string, appId: string): boolean {
    const map = this.bySession.get(sessionId)
    if (!map) return false
    const deleted = map.delete(appId)
    if (map.size === 0) this.bySession.delete(sessionId)
    return deleted
  }

  clearSession(sessionId: string): void {
    this.bySession.delete(sessionId)
  }

  getAuthorizedApp(sessionId: string, appId: string): AuthorizedAppRecord | null {
    return this.bySession.get(sessionId)?.get(appId) ?? null
  }

  listAuthorizedApps(sessionId: string): AuthorizedAppRecord[] {
    const map = this.bySession.get(sessionId)
    return map ? [...map.values()] : []
  }

  findTool(sessionId: string, appId: string, toolName: string): {
    record: AuthorizedAppRecord
    tool: MiniAppToolDefinition
  } | null {
    const record = this.getAuthorizedApp(sessionId, appId)
    if (!record) return null
    const tool = record.entry.manifest.tools?.find((item) => item.name === toolName)
    if (!tool) return null
    return { record, tool }
  }
}
