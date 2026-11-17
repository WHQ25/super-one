/** Keep the node listener up with no controller when this member offers a capability. */
export function meshMemberKeepsListener(
  status: { inMesh: boolean },
  selfKind: string | undefined,
): boolean {
  if (!status.inMesh) return false
  return selfKind === 'desktop' || selfKind === 'node'
}

export function nodeHostStaysUp(input: {
  holdOpen: boolean
  controllerCount: number
  livePairingToken: boolean
  inMeshOffering: boolean
}): boolean {
  return input.holdOpen || input.controllerCount > 0 || input.livePairingToken || input.inMeshOffering
}
