import { readdir } from 'node:fs/promises'

export function activate(context) {
  context.subscriptions.push(
    context.rpc.handle('list-files', async () => ({
      files: await readdir(context.workspace.rootPath),
    })),
    context.tools.handle('show_message', ({ text }) => {
      context.events.emit('display-message', { text })
      return { success: true, displayed: text }
    }),
  )
}
