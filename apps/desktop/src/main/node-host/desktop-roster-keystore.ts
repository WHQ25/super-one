import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { safeStorage } from 'electron'
import { onLegacyIdsRemembered, registerRosterKeyStore } from '@superone/runtime/mesh'
import { deletePairedDevice, findPairedPhone } from '../db/database'

let installed = false

function encryptedRosterKeyPath(nodeHome: string): string {
  return join(nodeHome, 'secrets', 'roster.key.enc')
}

function canEncrypt(): boolean {
  try {
    return Boolean(safeStorage?.isEncryptionAvailable?.())
  } catch {
    return false
  }
}

export function installDesktopMeshHooks(): void {
  if (installed) return
  installed = true
  registerRosterKeyStore({
    write(nodeHome, pem) {
      if (!canEncrypt()) return false
      try {
        const encrypted = safeStorage.encryptString(pem)
        const target = encryptedRosterKeyPath(nodeHome)
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
        writeFileSync(target, encrypted, { mode: 0o600 })
        try { chmodSync(target, 0o600) } catch {}
        const plain = join(nodeHome, 'secrets', 'roster.key')
        if (existsSync(plain)) rmSync(plain, { force: true })
        return true
      } catch {
        return false
      }
    },
    read(nodeHome) {
      const target = encryptedRosterKeyPath(nodeHome)
      if (!existsSync(target) || !canEncrypt()) return null
      try {
        return safeStorage.decryptString(readFileSync(target))
      } catch {
        return null
      }
    },
    remove(nodeHome) {
      const target = encryptedRosterKeyPath(nodeHome)
      if (existsSync(target)) rmSync(target, { force: true })
    },
  })
  onLegacyIdsRemembered((_nodeHome, ids) => {
    for (const id of ids) {
      try {
        const phone = findPairedPhone({ keyId: id }) ?? findPairedPhone({ id })
        if (phone) deletePairedDevice(phone.deviceId)
      } catch {}
    }
  })
}
