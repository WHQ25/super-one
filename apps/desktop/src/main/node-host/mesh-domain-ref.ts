export interface MeshDomainRef {
  nodeHome: string
  memberFingerprint: string
  experimentalMeshEnabled(): boolean
  /** Whether this desktop holds a mesh roster now. */
  inMesh(): boolean
  /** Capability ids this desktop offers now, as its descriptor lists them. */
  offered?(): string[]
}

let active: MeshDomainRef | null = null

export function setActiveMeshDomain(ref: MeshDomainRef | null): void {
  active = ref
}

export function getActiveMeshDomain(): MeshDomainRef | null {
  return active
}

/** The active domain when the experimental mesh is on and this desktop is in a mesh, else null. */
export function meshActiveDomain(): MeshDomainRef | null {
  return active && active.experimentalMeshEnabled() && active.inMesh() ? active : null
}
