import { useEffect } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { useActivityPanelStore } from '@/stores/activity-panel'
import { useAgentViewfinderStore } from '@/stores/agent-viewfinder'
import { useChatStore } from '@/stores/chat'
import { selectActiveChatSessionId } from '@/stores/chat-store/selectors'
import { useDeviceInstanceStore } from '@/stores/device-instances'
import { useDevicePipStore } from '@/stores/device-pip'
import { DeviceOverlaySurface } from './DeviceOverlaySurface'
import { DevicePictureInPicture } from './DevicePictureInPicture'

const device = {
  id: 'android:storybook', provider: 'android', platform: 'android', width: 1920, height: 1080,
} as const

function Scene() {
  const sessionId = useChatStore(selectActiveChatSessionId)
  const hidden = useDevicePipStore((s) => s.hiddenInstanceId)
  const slot = useDevicePipStore((s) => s.readyInstanceId
    ? s.overlaySlots[s.readyInstanceId] ?? s.pipSlots[s.readyInstanceId]
    : undefined)

  useEffect(() => {
    if (!sessionId) return
    const instances = useDeviceInstanceStore.getState()
    const pip = useDevicePipStore.getState()
    const id = instances.open(sessionId, device.id)
    useActivityPanelStore.getState().setShowPanel(false)
    useAgentViewfinderStore.getState().activate(sessionId, 'device', device.id)
    pip.setReady(id, device)
    pip.expandPreview(id)
    return () => {
      useAgentViewfinderStore.getState().clear(sessionId, { kind: 'device', targetId: device.id })
      pip.restorePreview(id)
      pip.forgetReady(id)
      instances.close(id)
    }
  }, [sessionId])

  return (
    <div data-chat-root="" className="min-h-screen bg-sidebar p-8">
      {hidden && (
        <button onClick={() => useDevicePipStore.getState().restorePreview(hidden)}>Restore preview</button>
      )}
      <div className="pointer-events-none fixed inset-0">
        <DeviceOverlaySurface />
        {/* A full-bleed stand-in makes any overlap with the measured device visible. */}
        {slot && (
          <div
            data-device-host=""
            className="absolute grid place-items-center bg-primary text-primary-foreground"
            style={{
              left: slot.left, top: slot.top, width: slot.width, height: slot.height,
              pointerEvents: slot.mode === 'overlay' ? 'auto' : 'none',
            }}
          >
            {slot.width} × {slot.height}
          </div>
        )}
        <DevicePictureInPicture />
      </div>
    </div>
  )
}

export default {
  title: 'Device/DevicePictureInPicture',
  component: DevicePictureInPicture,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof DevicePictureInPicture>

export const Expanded: StoryObj<typeof DevicePictureInPicture> = { render: () => <Scene /> }
