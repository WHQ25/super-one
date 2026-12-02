/** The portable `scheme` prop that matches the preview's Theme toolbar. */
export function storyScheme(context: { globals: { theme?: string } }): 'light' | 'dark' {
  return context.globals.theme === 'dark' ? 'dark' : 'light'
}
