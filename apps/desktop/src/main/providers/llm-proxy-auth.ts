/**
 * Env var through which `llm-proxy-manager.ts` hands the inbound key to the forked
 * `llm-proxy-entry.ts`. Env rather than argv keeps it out of process listings.
 */
export const PROXY_API_KEY_ENV = 'SUPERONE_PROXY_KEY'
