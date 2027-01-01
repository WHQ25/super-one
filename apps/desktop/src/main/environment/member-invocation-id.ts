/**
 * Connection ids of the connections this desktop dials as a mesh member to
 * a session host that asked it to run tools, so one is never mistaken for a
 * pairing.
 */
const PREFIX = 'member:'

export const memberInvocationId = (environmentId: string): string => `${PREFIX}${environmentId}`

export const isMemberInvocation = (connectionId: string): boolean => connectionId.startsWith(PREFIX)

/** The environment such a connection id names; null for any other id. */
export const memberInvocationEnvironment = (connectionId: string): string | null =>
  isMemberInvocation(connectionId) ? connectionId.slice(PREFIX.length) : null
