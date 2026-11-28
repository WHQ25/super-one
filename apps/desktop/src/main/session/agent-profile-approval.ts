/** Default launch pre-approval: built-in agents follow live settings, so the consent binds no stored configuration. */
import { isDefaultLaunchPreapprovalEnabled } from './agent-profile-feature'
import type { SessionAgentLaunchProposal, SessionAgentProfile } from '@superone/shared/agent-types'
import { matchesProfileLaunchDefaults } from '@superone/shared/agent-profile-launch'
import { isAcpProtocolHarness } from '@superone/shared/acp-brand'
import { isDefaultSessionProvider } from '@superone/shared/session-provider-definitions'
import { getSessionProvider } from './session-provider-repo'
import { resolveProviderRowId } from './agent-profiles'

/** A built-in harness agent the user lets launch at its current defaults without review. */
export function isAgentProfileApproved(profile: SessionAgentProfile): boolean {
  if (!isDefaultLaunchPreapprovalEnabled()) return false
  if (isAcpProtocolHarness(profile.harnessId) && !profile.acpAgentId?.trim()) return false
  const row = getSessionProvider(resolveProviderRowId(profile.id))
  return !!row && isDefaultSessionProvider(row)
}

/** Local same-project work at the built-in agent's current defaults. */
export function isPreapprovedProfileLaunch(profile: SessionAgentProfile, launch: SessionAgentLaunchProposal, cwd: string): boolean {
  return matchesProfileLaunchDefaults(launch, profile.defaultConfig, cwd) && isAgentProfileApproved(profile)
}
