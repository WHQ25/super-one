import { existsSync } from 'node:fs'
import { join } from 'node:path'

export function resolveMeshDbPath(nodeHome: string): string {
  const nodeDb = join(nodeHome, 'node.db')
  const stateDb = join(nodeHome, 'state.sqlite')
  if (existsSync(nodeDb) && !existsSync(stateDb)) return nodeDb
  return stateDb
}

export function existingMeshDbPaths(nodeHome: string): string[] {
  const paths = [join(nodeHome, 'state.sqlite'), join(nodeHome, 'node.db')].filter((candidate) => existsSync(candidate))
  return paths.length > 0 ? paths : [resolveMeshDbPath(nodeHome)]
}
