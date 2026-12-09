import { configureAntigravityHost } from '@superone/acp/antigravity-host'
import { decryptSecret, encryptSecretIfAvailable } from '../crypto/secret-store'

// The shared Antigravity account store encrypts API keys with safeStorage.
// Its home comes from SUPERONE_HOME, which the main entry exports at startup.
configureAntigravityHost({
  encryptSecret: encryptSecretIfAvailable,
  decryptSecret,
})
