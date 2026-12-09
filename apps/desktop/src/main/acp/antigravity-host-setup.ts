import { configureAntigravityHost } from '@superone/acp/antigravity-host'
import { unwatchBashOutput } from '../bash-output-watcher'
import { decryptSecret, encryptSecretIfAvailable } from '../crypto/secret-store'

// The shared Antigravity account store encrypts API keys with safeStorage.
// Its home comes from SUPERONE_HOME, which the main entry exports at startup.
// Background Bash tasks stop desktop's live log tail when they finish.
configureAntigravityHost({
  encryptSecret: encryptSecretIfAvailable,
  decryptSecret,
  stopBashOutputWatch: unwatchBashOutput,
})
