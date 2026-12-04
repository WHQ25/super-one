import { createCodePlugin } from '@streamdown/code'
import { CODE_THEMES } from './code-highlight-protocol'
import { offThreadCodePlugin } from './code-highlight-worker-client'

export const codePlugin = offThreadCodePlugin(createCodePlugin({ themes: CODE_THEMES.dark }), 'dark')
export const codePluginLight = offThreadCodePlugin(createCodePlugin({ themes: CODE_THEMES.light }), 'light')
