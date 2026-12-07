import { defaultHostProbes, deriveOffered } from '@superone/shared/environment'
import { SHARED_RPC_METHODS } from '@superone/runtime/server'
import { CLI_EXTENSION_METHODS } from './rpc/handlers'

/** Capability ids this node offers, from the methods it serves and what its host can do. */
export function cliHostOffers(): string[] {
  return deriveOffered({ methods: [...SHARED_RPC_METHODS, ...CLI_EXTENSION_METHODS], probes: defaultHostProbes() })
    .filter((item) => item.state === 'available')
    .map((item) => item.id)
}
