import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openNodeDatabase } from '../db/database'
import { AuthService } from '../server/auth-service'
import { loadOrCreateIdentity } from '../server/identity'
import { clientSessionLabel } from './client-label'
import { createMesh } from './store'

const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

it('names a mesh member client session by its roster name', () => {
  const home = mkdtempSync(join(tmpdir(), 'client-label-'))
  homes.push(home)
  const member = createMesh(home, { name: 'lab' }).members![0]!
  const auth = new AuthService(openNodeDatabase(join(home, 'state.sqlite')), loadOrCreateIdentity(home))
  const { clientSessionId } = auth.upsertMeshSession({ fingerprint: member.key, publicKeyPem: '', kind: 'desktop' })

  expect(member.name).toBeTruthy()
  expect(clientSessionLabel(auth, home, clientSessionId)).toBe(member.name)
  expect(clientSessionLabel(auth, home, 'unknown-client')).toBeNull()
})
