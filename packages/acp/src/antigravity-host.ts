/**
 * Host services the Antigravity account store needs. Desktop binds Electron
 * `safeStorage`; other hosts keep the defaults.
 */
export interface AntigravityHostPorts {
  /** At-rest encryption for stored API keys; may return the input unchanged. */
  encryptSecret: (plain: string) => string
  /** Inverse of `encryptSecret`; returns '' for a value this host cannot read. */
  decryptSecret: (stored: string) => string
}

const ENCRYPTED_PREFIX = 'enc:v1:'

const defaultPorts: AntigravityHostPorts = {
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
