import type { ConfigConfirmResourceOp } from './agent-types'

/** A credential row the user left without a value. */
export function isBlankSecret(value: unknown): boolean {
  return typeof value !== 'string' || !value.trim()
}

/**
 * What confirming a blank credential row does: a new record is saved without one, an existing record
 * keeps the one it has. Null when the row is filled in, or belongs to a prompt with its own rules.
 */
export function blankSecretEffect(
  operation: ConfigConfirmResourceOp['operation'] | undefined,
  value: unknown,
): 'saved-without' | 'kept' | null {
  if (!isBlankSecret(value)) return null
  if (operation === 'create') return 'saved-without'
  return operation === 'update' ? 'kept' : null
}
