import { isBuiltinCapabilityId } from '@superone/shared/capability-prompt-tags'
import type { MentionKind } from '@/stores/chat'

export function resolveComposerMentionAttrs(
  value: string,
  kindHint?: MentionKind,
  displayNameHint?: string,
  isAgentName?: (name: string) => boolean,
): { kind: MentionKind; value: string; displayName: string } {
  if (kindHint === 'miniapp' || kindHint === 'desktop-app' || kindHint === 'session' || kindHint === 'git' || kindHint === 'mcp-resource' || kindHint === 'environment' || kindHint === 'agent-profile') {
    return {
      kind: kindHint,
      value,
      displayName: displayNameHint || value,
    }
  }
  if (kindHint === 'agent' || kindHint === 'file' || kindHint === 'directory') {
    const normalized = kindHint === 'directory' && value && !value.endsWith('/') ? `${value}/` : value
    return {
      kind: kindHint,
      value: normalized,
      displayName: displayNameHint || normalized.split('/').filter(Boolean).pop() || normalized,
    }
  }
  if (kindHint && isBuiltinCapabilityId(kindHint)) {
    return {
      kind: kindHint,
      value: kindHint,
      displayName: displayNameHint || kindHint,
    }
  }
  const kind: MentionKind = isAgentName?.(value) ? 'agent' : value.endsWith('/') ? 'directory' : 'file'
  const normalized = kind === 'directory' && value && !value.endsWith('/') ? `${value}/` : value
  return {
    kind,
    value: normalized,
    displayName: displayNameHint || normalized.split('/').filter(Boolean).pop() || normalized,
  }
}
