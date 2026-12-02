import { DOUBAO_DEFAULT_SPEAKER, DOUBAO_O2_SPEAKERS, isDoubaoO2Speaker } from '@superone/shared/doubao-realtime'
import { parseDesktopVoicePreference, type DesktopVoicePreference, type DesktopVoiceSettings } from '@superone/shared/desktop-voice-route'
import { getDb, maskApiKey } from '../../db/database'
import { decryptSecret, encryptSecret } from '../../crypto/secret-store'
import { geminiSpeechKeyStatus, getGeminiVoice, setGeminiSpeechKey, setGeminiVoice } from '../gemini/gemini-speech-settings'

const KEY = 'doubao.speechKey'
const FRONTEND = 'doubao.voiceFrontend'
const SPEAKER = 'doubao.speaker'

function readMeta(key: string): string {
  const row = getDb().prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as { value?: string } | undefined
  return row?.value ?? ''
}

function writeMeta(key: string, value: string): void {
  const db = getDb()
  if (!value) db.prepare('DELETE FROM app_meta WHERE key = ?').run(key)
  else db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

export function getDoubaoSpeechKey(): string {
  const stored = readMeta(KEY)
  return stored ? decryptSecret(stored) : ''
}

export function getDoubaoSpeaker(): string {
  const stored = readMeta(SPEAKER)
  return isDoubaoO2Speaker(stored) ? stored : DOUBAO_DEFAULT_SPEAKER
}

export function getDoubaoVoiceSettings(): DesktopVoiceSettings {
  const key = getDoubaoSpeechKey()
  return {
    preference: parseDesktopVoicePreference(readMeta(FRONTEND)),
    speaker: getDoubaoSpeaker(),
    geminiVoice: getGeminiVoice(),
    key: { configured: key.length > 0, masked: key ? maskApiKey(key) : '' },
    geminiKey: geminiSpeechKeyStatus(),
  }
}

export function setDoubaoVoiceSettings(patch: {
  preference?: DesktopVoicePreference
  speaker?: string
  geminiVoice?: string
  apiKey?: string
  geminiApiKey?: string
}): DesktopVoiceSettings {
  if (patch.preference) writeMeta(FRONTEND, parseDesktopVoicePreference(patch.preference))
  if (patch.speaker !== undefined) {
    if (!isDoubaoO2Speaker(patch.speaker)) throw new Error('Doubao speaker is not a Seeduplex voice.')
    writeMeta(SPEAKER, patch.speaker)
  }
  if (patch.geminiVoice !== undefined) setGeminiVoice(patch.geminiVoice)
  if (patch.apiKey !== undefined) {
    const trimmed = patch.apiKey.trim()
    writeMeta(KEY, trimmed ? encryptSecret(trimmed) : '')
  }
  if (patch.geminiApiKey !== undefined) setGeminiSpeechKey(patch.geminiApiKey)
  return getDoubaoVoiceSettings()
}

export const DOUBAO_SPEAKER_IDS = DOUBAO_O2_SPEAKERS
