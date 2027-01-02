import { meshMemberName } from '@superone/runtime/mesh/store'

export interface MeshDomainRef {
  /** The device's node home; the homes of its meshes are under it (`mesh/homes.ts`). */
  nodeHome: string
  memberFingerprint: string
  experimentalMeshEnabled(): boolean
  /** Whether this desktop is in any mesh now. */
  inMesh(): boolean
  /** Capability ids this desktop offers now, as its descriptor lists them. */
  offered?(): string[]
  /** Whether a member is kept out of the mesh at `home`. */
  isHeld?(key: string, home: string): boolean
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

/** A mesh member's name, by environment id, while this desktop is in a mesh. */
export function activeMeshMemberName(environmentId: string): string | undefined {
  const domain = meshActiveDomain()
  return domain ? meshMemberName(domain.nodeHome, environmentId) : undefined
}
