import { getCredentialDecrypted } from '../providers/credential-store'

/** Resolve the real key for a connection test: a masked/empty value falls back to the stored credential secret. */
export function resolveTestApiKey(data: { api_key?: string; credential_id?: string }): string {
  const provided = data.api_key ?? ''
  if (provided && !provided.startsWith('***')) return provided
  if (data.credential_id) {
    const cred = getCredentialDecrypted(data.credential_id)
    if (cred) return cred.secretEnv ? (process.env[cred.secretEnv] ?? '') : cred.secret
  }
  return provided
}

/** Reads one stored credential, secret included, from a paired node (`provider.getCredentialDecrypted`). */
export type NodeCredentialReader = (connectionId: string, credentialId: string) => Promise<unknown>

/**
 * The key for a connection test or model discovery against the settings target.
 * A credential saved on a node exists only in that node's store, so its secret
 * is read from the node. The request still leaves from this desktop.
 */
export async function resolveTestApiKeyOn(
  data: { api_key?: string; credential_id?: string; connectionId?: string },
  readNodeCredential: NodeCredentialReader,
): Promise<string> {
  if (!data.connectionId || data.connectionId === 'local') return resolveTestApiKey(data)
  const provided = data.api_key ?? ''
  if (provided && !provided.startsWith('***')) return provided
  if (!data.credential_id) return provided
  const cred = await readNodeCredential(data.connectionId, data.credential_id) as { secret?: unknown; secretEnv?: unknown } | null
  if (typeof cred?.secretEnv === 'string' && cred.secretEnv) {
    throw new Error(`This key is read from ${cred.secretEnv} on the node and cannot be tested from this desktop`)
  }
  return typeof cred?.secret === 'string' && cred.secret ? cred.secret : provided
}
