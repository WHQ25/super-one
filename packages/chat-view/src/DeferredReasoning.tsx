import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { useDeferredText } from './use-deferred-text'
import { ReasoningBlock, type ReasoningBlockProps } from './presenters/ReasoningBlock'

type Props = ReasoningBlockProps & { remoteDetails?: string[] }
export function DeferredReasoning({ remoteDetails, ...props }: Props) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const deferred = Boolean(remoteDetails?.length)
  // Auto-expand prefetches live detail and opens only once text arrives, so a
  // streaming row never opens onto a loading placeholder.
  const prefetch = deferred && Boolean(props.autoExpand) && !props.blockDone
  const { text, error, loading, retry } = useDeferredText(remoteDetails, expanded || prefetch, props.blockDone)
  return <ReasoningBlock {...props}
    autoExpand={deferred ? props.autoExpand && Boolean(text) : props.autoExpand}
    showContent={deferred || props.showContent}
    onExpandedChange={setExpanded} onRetry={error ? retry : undefined}
    text={deferred ? (error || (loading && !text ? t('common.loading') : text)) : props.text} />
}
