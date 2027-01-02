import { onlineMeshHomes } from './homes'
import { meshStatus } from './store'
import { loadOrCreateIdentity } from '../server/identity'

/** Keep the node listener up with no controller when this member offers a capability. */
export function meshMemberKeepsListener(
  status: { inMesh: boolean },
  selfKind: string | undefined,
): boolean {
  if (!status.inMesh) return false
  return selfKind === 'desktop' || selfKind === 'node'
}

/** The same over every mesh the device is in now. */
export function meshKeepsListener(nodeHome: string): boolean {
  return onlineMeshHomes(nodeHome).some((home) => {
    const status = meshStatus(home)
    if (!status.inMesh) return false
    const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
    return meshMemberKeepsListener(status, status.members?.find((member) => member.key === self)?.kind)
  })
}

export function nodeHostStaysUp(input: {
  holdOpen: boolean
  controllerCount: number
  livePairingToken: boolean
  inMeshOffering: boolean
}): boolean {
  return input.holdOpen || input.controllerCount > 0 || input.livePairingToken || input.inMeshOffering
}
