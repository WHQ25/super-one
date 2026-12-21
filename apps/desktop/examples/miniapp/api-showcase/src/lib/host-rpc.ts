export async function callHost<T = unknown>(action: string, args: Record<string, unknown> = {}): Promise<T> {
  switch (action) {
    case 'reveal': {
      const info = await window.superone.backend.call<{ rootPath: string }>('get-workspace-root')
      return window.superone.host.revealInFolder(info.rootPath) as Promise<T>
    }
    case 'openLink':
      return window.superone.host.openExternal(String(args.url ?? '')) as Promise<T>
    case 'copy':
      return window.superone.host.clipboard.write(String(args.text ?? '')) as Promise<T>
    case 'paste':
      return window.superone.host.clipboard.read() as Promise<T>
    case 'toast':
      return window.superone.host.toast(
        String(args.message ?? ''),
        args.toastType as 'success' | 'error' | 'warning' | 'info',
      ) as Promise<T>
    case 'sendPrompt':
      return window.superone.agent.sendPrompt(String(args.text ?? '')) as Promise<T>
    case 'setContext':
      return window.superone.agent.setContext({
        summary: String(args.summary ?? ''),
        content: String(args.content ?? ''),
        mode: args.mode === 'suggest' ? 'suggest' : 'inject',
        color: args.color as string | undefined,
      }) as Promise<T>
    case 'clearContext':
      return window.superone.agent.clearContext() as Promise<T>
    case 'locale':
      return window.superone.locale.get() as T
    default:
      throw new Error(`Unknown host action: ${action}`)
  }
}
