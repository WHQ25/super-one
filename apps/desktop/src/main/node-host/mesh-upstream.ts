import type { MeshUpstream } from '@superone/runtime/mesh/vouchers'

/**
 * This desktop's link to another member, for a voucher it asks its granter
 * for and a withdrawal it passes on: the node it is connected to, or a
 * session host it runs tools for. Null while there is neither.
 */
export const desktopMeshUpstream: MeshUpstream = async (member) => {
  const { getEnvironmentHost } = await import('../environment/environment-host')
  return getEnvironmentHost().meshMemberLink(member.environmentId)
}
