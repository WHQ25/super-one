/**
 * Host services the shared Antigravity modules need. Desktop binds Electron
 * `safeStorage` and its bash-output watcher; other hosts keep the defaults.
 */
export interface AntigravityHostPorts {
  /** At-rest encryption for stored API keys; may return the input unchanged. */
  encryptSecret: (plain: string) => string
  /** Inverse of `encryptSecret`; returns '' for a value this host cannot read. */
  decryptSecret: (stored: string) => string
  /** Stops the host's live tail of a background Bash task's log, if it has one. */
  stopBashOutputWatch: (toolUseId: string) => void
}

const ENCRYPTED_PREFIX = 'enc:v1:'

const defaultPorts: AntigravityHostPorts = {
  encryptSecret: (plain) => plain,
  // Another host's ciphertext is unreadable here; never hand it out as a key.
  decryptSecret: (stored) => (stored.startsWith(ENCRYPTED_PREFIX) ? '' : stored),
  stopBashOutputWatch: () => {},
}

let ports = defaultPorts

export function configureAntigravityHost(next: Partial<AntigravityHostPorts>): void {
  ports = { ...ports, ...next }
}

export function antigravityHost(): AntigravityHostPorts {
  return ports
}
