/** Connection ids of environments members of the mesh let this desktop use; none of them is a pairing. */
const PREFIX = 'mesh-'

export const meshEnvironmentId = (memberKey: string): string => `${PREFIX}${memberKey}`

export const isMeshEnvironment = (connectionId: string): boolean => connectionId.startsWith(PREFIX)
