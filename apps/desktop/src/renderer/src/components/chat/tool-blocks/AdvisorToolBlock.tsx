import {
  AdvisorToolBlockPresenter,
  type AdvisorToolBlockPresenterProps,
} from '@superone/chat-view/presenters/AdvisorToolBlock'
import { formatTokens } from '../chat-shared'
import { DesktopSubagentMarkdown } from '../subagent/subagent-markdown'
import { useSubagentColors } from '../subagent/use-subagent-colors'

export type AdvisorToolBlockProps = Omit<AdvisorToolBlockPresenterProps, 'colors' | 'formatTokens' | 'Markdown'>

export function AdvisorToolBlock(props: AdvisorToolBlockProps) {
  const colors = useSubagentColors(props.toolUseId ?? '')
  return <AdvisorToolBlockPresenter {...props} colors={colors} formatTokens={formatTokens} Markdown={DesktopSubagentMarkdown} />
}
