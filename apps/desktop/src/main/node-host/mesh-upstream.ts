import type { MeshUpstream } from '@superone/runtime/mesh/vouchers'

/**
 * This desktop's link to another member, for a voucher it asks its granter
 * for and a withdrawal it passes on: the node it is connected to, a session
 * host it runs tools for, or a member it dialed itself. Null while there is
 * none.
 */
export const desktopMeshUpstream: MeshUpstream = async (member) => {
  const { getEnvironmentHost } = await import('../environment/environment-host')
  const host = getEnvironmentHost()
  return host.meshMemberLink(member.environmentId) ?? host.memberLinks.open(member.environmentId)
}
