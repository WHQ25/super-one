import { APP_SETTINGS_ENTRIES, type SettingsCatalogEntry } from './settings-catalog-app'
import { CAPABILITY_SETTINGS_ENTRIES } from './settings-catalog-agent'

export type { SettingsCatalogEntry }

export const SETTINGS_CATALOG: readonly SettingsCatalogEntry[] = [
  ...APP_SETTINGS_ENTRIES,
  ...CAPABILITY_SETTINGS_ENTRIES,
]
