import { TranscriptEmptyState } from './TranscriptEmptyState'
export default { title: 'Chat/Portable/TranscriptEmptyState', component: TranscriptEmptyState,
  render: (props: Parameters<typeof TranscriptEmptyState>[0], context: { globals: { locale?: 'en' | 'zh' } }) => (
    <div style={{ width: 320 }}><TranscriptEmptyState {...props} locale={context.globals.locale ?? 'en'} /></div>
  ) }
export const Connecting = { args: { state: 'voice-starting' } }
export const Connected = { args: { state: 'voice-ready' } }
export const Stopping = { args: { state: 'voice-stopping' } }
export const VoiceHistory = { args: { state: 'voice-empty' } }
export const BackingCodex = { args: { state: 'codex' } }
