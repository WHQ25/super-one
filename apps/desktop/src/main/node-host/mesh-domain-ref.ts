export interface MeshDomainRef {
  nodeHome: string
  memberFingerprint: string
  experimentalMeshEnabled(): boolean
}

let active: MeshDomainRef | null = null

export function setActiveMeshDomain(ref: MeshDomainRef | null): void {
  active = ref
}

export function getActiveMeshDomain(): MeshDomainRef | null {
  return active
}
