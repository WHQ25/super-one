import { readdir } from 'node:fs/promises'

export function activate(context) {
  context.subscriptions.push(
    context.rpc.handle('list-files', async () => {
      return { files: await readdir(context.workspace.rootPath) }
    }),
    context.rpc.handle('get-workspace-root', () => ({
      rootPath: context.workspace.rootPath,
      environmentId: context.environment.environmentId,
      platform: context.environment.platform,
    })),
    context.tools.handle('show_message', ({ text }) => {
      context.events.emit('display-message', { text })
      return { success: true, displayed: text }
    }),
    context.tools.handle('confirm_purchase', (args) => {
      const orderId = `ord_${Math.random().toString(36).slice(2, 8)}`
      context.events.emit('display-message', {
        text: `Purchase placed: item=${args.item_id} qty=${args.final_qty} payment=${args.payment}`,
      })
      return {
        order_id: orderId,
        item_id: args.item_id,
        qty: args.final_qty,
        payment: args.payment,
        summary: `${orderId} · ${args.final_qty} × ${args.item_id} (${args.payment})`,
      }
    }),
  )
}
