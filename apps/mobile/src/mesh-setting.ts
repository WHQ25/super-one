/** Phone copy of the experimental device-mesh gate. Absent means off. */
export const EXPERIMENTAL_MESH_STORAGE_KEY = 'experimentalMeshEnabled'

export function experimentalMeshFromStored(value: string | null | undefined): boolean {
  return value === '1'
}

export function experimentalMeshStoredValue(enabled: boolean): string {
  return enabled ? '1' : '0'
}
