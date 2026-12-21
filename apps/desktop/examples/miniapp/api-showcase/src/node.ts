import type { SuperOneMiniAppContext } from '@superone/shared/miniapp-host-api'

export async function activate(context: SuperOneMiniAppContext) {
  context.subscriptions.push(
    context.rpc.handle('get-workspace-root', () => ({
      rootPath: context.workspace.rootPath,
      environmentId: context.environment.environmentId,
      platform: context.environment.platform,
    })),
    context.tools.handle('show_message', (args) => {
      const text = String(args.text ?? '')
      context.events.emit('tool-log', { text })
      return { success: true, summary: text.slice(0, 40) }
    }),
    context.tools.handle('confirm_action', (args) => {
      const approved = args.approved === true
      const action = String(args.action ?? '')
      const note = String(args.note ?? '')
      const result = {
        action,
        note,
        approved,
        at: new Date().toLocaleTimeString(),
        summary: `${action} · ${approved ? 'approved' : 'cancelled'}`,
      }
      context.events.emit('tool-log', { text: result.summary })
      return result
    }),
    context.tools.handle('bump_counter', async (args) => {
      const by = typeof args.by === 'number' ? args.by : 1
      const counter = (await context.workspaceState.get<number>('counter')) ?? 0
      const previous = counter
      const value = counter + by
      await context.workspaceState.update('counter', value)
      return { previous, value, by, summary: `${previous} → ${value} (+${by})` }
    }),
  )
}
