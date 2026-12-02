import { CursorPermissionModeList, cursorPermissionModeOption } from './CursorPermissionModeList'
import { CursorPermissionSelector } from './CursorPermissionSelector'
import { CURSOR_PERMISSION_MODES, resolveCursorPermissionMode } from './cursor-permission-modes'
import { CursorModelSelector } from './CursorModelSelector'
import Cursor from '@lobehub/icons/es/Cursor/components/Mono'
import type { HarnessControls } from '../controls'
import { CursorLaunchModel } from './launch-model'

export const cursorControls: HarnessControls = {
  ModelControl: CursorModelSelector,
  LaunchModelControl: CursorLaunchModel,
  PickerIcon: ({ size }) => <Cursor size={size} />,
  PermissionControl: CursorPermissionSelector,
  launchPermission: (value, select) => {
    const mode = resolveCursorPermissionMode(value)
    const option = cursorPermissionModeOption(mode)
    return {
      labelKey: `chat.cursorPermissionModes.${option.labelKey}.label`,
      icon: option.icon,
      toneClass: `${option.color} ${option.hoverBg}`,
      content: <CursorPermissionModeList activeMode={mode} availableModes={CURSOR_PERMISSION_MODES} onSelect={select} />,
    }
  },
}
