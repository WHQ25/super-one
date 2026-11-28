import { readAppSettings } from '../app-settings-service'

/**
 * Default launch pre-approval (docs/features/agent-profile-preapproval.md): a
 * local same-project collaboration launch of a built-in agent at the user's
 * current defaults starts without a confirm card.
 */
export function isDefaultLaunchPreapprovalEnabled(): boolean {
  return readAppSettings().defaultLaunchPreapprovalEnabled === true
}
