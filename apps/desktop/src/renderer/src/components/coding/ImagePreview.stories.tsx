import type { Meta, StoryObj } from '@storybook/react-vite'
import { ImagePreview } from './ImagePreview'

const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
const body = `<circle cx="450" cy="600" r="330" fill="#f59e0b"/><circle cx="450" cy="600" r="150" fill="none" stroke="#1d4ed8" stroke-width="60"/><text x="450" y="1100" text-anchor="middle" font-family="sans-serif" font-size="90" font-weight="700" fill="#18181b">POSTER</text>`
const sized = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 1200" width="900" height="1200"><rect width="900" height="1200" fill="#fef3c7"/>${body}</svg>`)
const viewBoxOnly = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 1200">${body}</svg>`)
const tiny = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><path d="M12 2l3 7h7l-5.5 4.5 2 7.5-6.5-4.5L5.500 21l2-7.500L2 9h7z" fill="#f59e0b"/></svg>`)

const meta = {
  title: 'Coding/ImagePreview',
  component: ImagePreview,
  parameters: { layout: 'fullscreen' },
  decorators: [(Story) => <div className="h-screen w-full bg-background p-8"><Story /></div>],
  args: { src: sized, alt: 'poster.svg' },
} satisfies Meta<typeof ImagePreview>
export default meta

type Story = StoryObj<typeof meta>
/** An SVG that states its size shows like any picture. */
export const Svg: Story = {}
/** An SVG with only a viewBox, and transparent areas, fills the view on a checkerboard. */
export const SvgViewBoxOnly: Story = { args: { src: viewBoxOnly, alt: 'poster-viewbox.svg' } }
/** A small vector icon is enlarged to a useful size; it has no pixels to blur. */
export const SvgIcon: Story = { args: { src: tiny, alt: 'star.svg' } }
