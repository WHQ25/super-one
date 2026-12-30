import { BeforeAfterSlider, type BeforeAfterSliderProps } from '@superone/chat-view/presenters/BeforeAfterSlider'

export type ImageCompareProps = Pick<BeforeAfterSliderProps, 'before' | 'after' | 'beforeLabel' | 'afterLabel' | 'label'>

export function ImageCompare(props: ImageCompareProps) {
  return <BeforeAfterSlider {...props} />
}
