export { acpHostContextText } from '@superone/shared/superone-system-prompt'

/** Grok (and other ACP agents) parse slash commands from the first text block. */
export function isLeadingSlashPrompt(text: string): boolean {
  return text.trimStart().startsWith('/')
}
