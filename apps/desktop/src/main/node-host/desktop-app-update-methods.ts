import { DESKTOP_APP_UPDATE_METHOD, OPERATION_SCOPES } from '@superone/shared/environment'
import { asRecord, mapThrown, requireScopes } from '@superone/runtime/server/rpc-helpers'
import type { DesktopExtension } from './desktop-domain'

export interface DesktopAppUpdatePorts {
  /** This desktop's setting: may a paired controller update the app? */
  allowed: () => Promise<boolean>
  /** Check the feed for exactly this version and start the update. */
  start: (targetVersion: string) => Promise<void>
}

/**
 * Lets a controller keep this desktop on its own version. Only a node admin
 * asks, and only when this desktop's user allows it; the answer comes once the
 * download has started, and the app restarts on its own when it is ready.
 */
export function createDesktopAppUpdateMethods(ports: DesktopAppUpdatePorts): DesktopExtension {
  return {
    methods: new Set([DESKTOP_APP_UPDATE_METHOD]),
    dispatch: async (method, payload, ctx) => {
      if (method !== DESKTOP_APP_UPDATE_METHOD) return null
      const denied = requireScopes(ctx.client, OPERATION_SCOPES.adminNode)
      if (denied) return denied
      const targetVersion = asRecord(payload).targetVersion
      if (typeof targetVersion !== 'string' || !targetVersion.trim()) {
        return { error: { code: 'invalid_argument', message: 'targetVersion is required' } }
      }
      try {
        if (!(await ports.allowed())) {
          return {
            error: {
              code: 'failed_precondition',
              message: 'Updates from paired desktops are turned off on this computer',
              details: { reason: 'app_update_disabled' },
            },
          }
        }
        await ports.start(targetVersion.trim())
        return { result: { started: true } }
      } catch (err) {
        return mapThrown(err)
      }
    },
  }
}
