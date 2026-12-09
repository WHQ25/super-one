import { configureAntigravityHost } from '@superone/acp/antigravity-host'
import { decryptSecret, encryptSecretIfAvailable } from '../crypto/secret-store'
import { superoneHome } from '../superone-home'

// Imported first by the main entry: the shared Antigravity account and profile
// modules then resolve this app's variant home and safeStorage cipher.
configureAntigravityHost({
  superoneHome,
  encryptSecret: encryptSecretIfAvailable,
  decryptSecret,
})
