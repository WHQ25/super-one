import { useEffect, useRef, useState } from 'react'
import { TransformWrapper, TransformComponent, type ReactZoomPanPinchContentRef } from 'react-zoom-pan-pinch'
import { isSvgSource } from '@/lib/svg-source'
import { IMAGE_ZOOM_CONFIG, ImageZoomControls, useImageZoomKeyboard } from './image-zoom-shared'

interface ImagePreviewProps {
  src: string
  alt: string
  disableArrowKeys?: boolean
}

export default function ImagePreviewImpl({ src, alt, disableArrowKeys = false }: ImagePreviewProps) {
  const apiRef = useRef<ReactZoomPanPinchContentRef | null>(null)
  const [vectorRatio, setVectorRatio] = useState<number | null>(null)
  const [ratioFor, setRatioFor] = useState(src)
  if (ratioFor !== src) {
    setRatioFor(src)
    setVectorRatio(null)
  }

  useEffect(() => {
    apiRef.current?.resetTransform()
  }, [src])

  useImageZoomKeyboard(apiRef, disableArrowKeys)

  return (
    <div className="relative h-full w-full">
      <TransformWrapper ref={apiRef} {...IMAGE_ZOOM_CONFIG}>
        <ImageZoomControls />
        <TransformComponent
          wrapperStyle={{ width: '100%', height: '100%' }}
          contentStyle={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', containerType: 'size' }}
        >
          <img
            src={src}
            alt={alt}
            draggable={false}
            onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget
              if (isSvgSource(src, alt) && naturalWidth > 0 && naturalHeight > 0) setVectorRatio(naturalWidth / naturalHeight)
              apiRef.current?.resetTransform()
            }}
            style={vectorRatio ? { aspectRatio: vectorRatio, width: `min(100cqw, calc(100cqh * ${vectorRatio}))` } : undefined}
            className="image-checkerboard max-h-full max-w-full select-none object-contain"
          />
        </TransformComponent>
      </TransformWrapper>
    </div>
  )
}
