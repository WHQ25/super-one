import { Streamdown } from 'streamdown'
import type { SubagentMarkdownProps } from '@superone/chat-view/presenters/SubagentBlock'
import {
  streamdownComponents,
  streamdownControls,
  streamdownLinkSafety,
  streamdownPlugins,
  streamdownRehypePlugins,
} from '../chat-shared'

/** Markdown for a subagent-style card's output (subagents, the Claude advisor). */
export function DesktopSubagentMarkdown({ text }: SubagentMarkdownProps) {
  return (
    <Streamdown
      className="chat-md"
      plugins={streamdownPlugins}
      rehypePlugins={streamdownRehypePlugins}
      components={streamdownComponents}
      controls={streamdownControls}
      linkSafety={streamdownLinkSafety}
    >
      {text}
    </Streamdown>
  )
}
