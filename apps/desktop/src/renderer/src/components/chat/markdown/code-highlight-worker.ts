import { createCodePlugin } from '@streamdown/code'
import { CODE_THEMES, type CodeHighlightRequest, type CodeHighlightResponse, type CodeHighlightResult } from './code-highlight-protocol'

const plugins = {
  dark: createCodePlugin({ themes: CODE_THEMES.dark }),
  light: createCodePlugin({ themes: CODE_THEMES.light }),
}

/** Tokens as plain data. The grammar state on a result holds class instances, which do not clone. */
function plain(result: CodeHighlightResult): CodeHighlightResult {
  return {
    fg: result.fg,
    bg: result.bg,
    themeName: result.themeName,
    rootStyle: result.rootStyle,
    tokens: result.tokens.map(line => line.map(token => ({
      content: token.content,
      offset: token.offset,
      color: token.color,
      bgColor: token.bgColor,
      fontStyle: token.fontStyle,
      htmlStyle: token.htmlStyle,
      htmlAttrs: token.htmlAttrs,
    }))),
  }
}

self.onmessage = (event: MessageEvent<CodeHighlightRequest>) => {
  const { id, theme, code, language } = event.data
  const plugin = plugins[theme]
  const reply = (result: CodeHighlightResult) => {
    const response: CodeHighlightResponse = { id, ok: true, result: plain(result) }
    self.postMessage(response)
  }
  try {
    const ready = plugin.highlight({ code, language: language as never, themes: plugin.getThemes() }, reply)
    if (ready) reply(ready)
  } catch {
    const response: CodeHighlightResponse = { id, ok: false }
    self.postMessage(response)
  }
}
