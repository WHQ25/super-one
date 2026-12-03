import type { ChatMessage } from './agent-types'
import { visibleAssistantText } from './voice-delegation'

export function formatVoiceCallDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function cleanVoiceText(raw: string): string {
  const cleaned = visibleAssistantText(raw).trim()
  const base = cleaned || raw.replace(/<\/?spoken\b[^>]*>/gi, ' ').trim()
  return base.replace(/\s+/g, ' ').trim()
}

function capText(text: string, max: number): string {
  if (text.length <= max) return text
  if (max <= 1) return text.slice(0, max)
  return `${text.slice(0, max - 1)}…`
}

function extractChatText(message: ChatMessage): string {
  const raw = message.content
    .flatMap((block) => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
    .join(' ')
  return cleanVoiceText(raw)
}

export function botVoiceContextPreamble(messages: readonly ChatMessage[], maxChars = 3600): string | undefined {
  const eligible: Array<{ role: 'User' | 'Assistant'; text: string }> = []
  for (const message of messages) {
    if (message.role !== 'user' && message.role !== 'assistant') continue
    if (message.providerId === 'system' || message.metadata?.botNotice) continue
    const text = extractChatText(message)
    if (!text) continue
    eligible.push({
      role: message.role === 'user' ? 'User' : 'Assistant',
      text: capText(text, 500),
    })
  }
  const recent = eligible.slice(-8)
  if (!recent.length) return undefined
  const header = '<superone-bot-home-context>\nRecent messages from your Home Thread (read-only background for this voice call):'
  const footer = '</superone-bot-home-context>'
  const lines = recent.map((entry) => `- ${entry.role}: ${entry.text}`)
  while (lines.length > 1 && `${header}\n${lines.join('\n')}\n${footer}`.length > maxChars) {
    lines.shift()
  }
  const block = `${header}\n${lines.join('\n')}\n${footer}`
  return block.length > maxChars ? `${header}\n${capText(lines[0] ?? '', Math.max(40, maxChars - header.length - footer.length - 2))}\n${footer}` : block
}

export function summarizeBotVoiceCall(input: {
  segments: ReadonlyArray<{ role: string; text: string }>
  messages: readonly ChatMessage[]
  durationMs?: number
  max?: number
}): { cardSummary?: string; digestSummary: string; turns: number } {
  const max = input.max ?? 600
  const mergedSegments: Array<{ role: 'user' | 'assistant'; text: string }> = []
  for (const seg of input.segments) {
    const text = cleanVoiceText(seg.text)
    if (!text) continue
    const role: 'user' | 'assistant' = seg.role === 'user' ? 'user' : 'assistant'
    const last = mergedSegments[mergedSegments.length - 1]
    if (last && last.role === role) {
      last.text = `${last.text} ${text}`
    } else {
      mergedSegments.push({ role, text })
    }
  }

  let turns = mergedSegments.filter((seg) => seg.role === 'user').length
  if (turns === 0) {
    turns = input.messages.filter((m) => m.role === 'user' && m.providerId !== 'system' && !m.metadata?.botNotice).length
  }

  const assistantReplies = input.messages
    .filter((m) => m.role === 'assistant' && m.providerId !== 'system' && !m.metadata?.botNotice)
    .map(extractChatText)
    .filter(Boolean)

  let cardSummary: string | undefined
  if (assistantReplies.length > 0) {
    const last = assistantReplies[assistantReplies.length - 1]!
    const prev = assistantReplies.length >= 2 ? assistantReplies[assistantReplies.length - 2]! : ''
    const combined = prev && `${prev} ${last}`.length <= Math.min(240, max) ? `${prev} ${last}` : last
    cardSummary = capText(combined, max)
  } else if (mergedSegments.length > 0) {
    const lineSummary = mergedSegments
      .map((seg) => `${seg.role === 'user' ? 'User' : 'Bot'}: ${seg.text}`)
      .join(' · ')
    cardSummary = capText(lineSummary, max)
  }

  const userRequests = mergedSegments.filter((seg) => seg.role === 'user').slice(-3).map((seg) => capText(seg.text, 240))
  const spokenAssistants = mergedSegments.filter((seg) => seg.role === 'assistant').slice(-2).map((seg) => capText(seg.text, 300))
  const outcome = cardSummary ?? (spokenAssistants.length ? spokenAssistants.join(' ') : undefined)

  if (!userRequests.length && !outcome) {
    return {
      turns,
      digestSummary: 'Voice call ended with no transcript.',
    }
  }

  const parts: string[] = []
  if (input.durationMs !== undefined) {
    parts.push(`Duration ${formatVoiceCallDuration(input.durationMs)}`)
  }
  if (userRequests.length > 0) {
    parts.push(`User: ${userRequests.join(' / ')}`)
  }
  if (outcome) {
    parts.push(`Outcome: ${outcome}`)
  }
  return {
    ...(cardSummary ? { cardSummary } : {}),
    digestSummary: capText(parts.join('; '), 1200),
    turns,
  }
}
