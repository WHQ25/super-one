import { OpenCodeModelSelector } from './OpenCodeModelSelector'
import { OpenCodeAgentSelector } from './OpenCodeAgentSelector'
import OpenCode from '@lobehub/icons/es/OpenCode/components/Mono'
import type { HarnessControls } from '../controls'
import { OpenCodeLaunchModel } from './launch-model'

/** OpenCode has no permission modes; its native agent takes the permission slot. */
export const opencodeControls: HarnessControls = {
  ModelControl: OpenCodeModelSelector,
  LaunchModelControl: OpenCodeLaunchModel,
  PickerIcon: ({ size }) => <OpenCode size={size} />,
  PermissionControl: OpenCodeAgentSelector,
}
