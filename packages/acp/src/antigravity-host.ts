import { resolveSuperoneHome } from '@superone/runtime/fs/superone-home'

/**
 * Host services the Antigravity account and profile modules need. Desktop
 * binds its packaged variant home and Electron `safeStorage`; other hosts keep
 * the defaults.
 */
export interface AntigravityHostPorts {
  /** SuperOne data home. Antigravity state lives under `<home>/antigravity`. */
  superoneHome: () => string
  /** At-rest encryption for stored API keys; may return the input unchanged. */
  encryptSecret: (plain: string) => string
  /** Inverse of `encryptSecret`; returns '' for a value this host cannot read. */
  decryptSecret: (stored: string) => string
}

const ENCRYPTED_PREFIX = 'enc:v1:'

const defaultPorts: AntigravityHostPorts = {
  superoneHome: () => {
    // The packaged desktop variant is not in the environment; an unbound
    // Electron process would silently use another app's home.
    if (process.versions.electron) throw new Error('configureAntigravityHost() was not called in this Electron process')
    return resolveSuperoneHome()
  },
  encryptSecret: (plain) => plain,
  // Another host's ciphertext is unreadable here; never hand it out as a key.
  decryptSecret: (stored) => (stored.startsWith(ENCRYPTED_PREFIX) ? '' : stored),
}

let ports = defaultPorts

export function configureAntigravityHost(next: Partial<AntigravityHostPorts>): void {
  ports = { ...ports, ...next }
}

export function antigravityHost(): AntigravityHostPorts {
  return ports
}
