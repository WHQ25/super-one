import type { ImageAttachment } from '@superone/shared/agent-types'
import { hasComposerQuotes, type ComposerQuotes } from './composer-quotes'
import {
  EMPTY_COMPOSER_DRAFT,
  type ComposerDraftSnapshot,
} from './composer-draft-state'

/** Unsent composer contents keyed by the session they were typed in. */
export type SessionComposerSnapshot = ComposerDraftSnapshot & {
  attachments: ImageAttachment[]
  /**
   * Add to Chat quotes and comments. They point into this session's transcript,
   * so remote drafts and continuations, which leave it, carry none.
   */
  quotes?: ComposerQuotes
}

export const EMPTY_SESSION_COMPOSER: SessionComposerSnapshot = {
  ...EMPTY_COMPOSER_DRAFT,
  attachments: [],
}

/**
 * Pairing + project + session. New-session landing uses `new` so it does not
 * collide with a live id, and a reconnect to the same desktop can find it again.
 */
export function composerDraftKey(
  pairingId: string | null,
  projectPath: string | undefined,
  sessionId: string | null,
  environmentId?: string | null,
): string {
  const host = environmentId ? JSON.stringify([pairingId, environmentId]) : pairingId ?? ''
  return `${host}\n${projectPath ?? ''}\n${sessionId ?? 'new'}`
}

function cloneSnapshot(snapshot: SessionComposerSnapshot): SessionComposerSnapshot {
  return {
    text: snapshot.text,
    document: snapshot.document.map((segment) => (
      'text' in segment ? { text: segment.text } : 'paste' in segment ? { paste: segment.paste } : { mention: { ...segment.mention } }
    )),
    insertions: snapshot.insertions.map((insertion) => ({
      text: insertion.text,
      mention: { ...insertion.mention },
    })),
    attachments: snapshot.attachments.slice(),
    ...(snapshot.quotes
      ? {
          quotes: {
            userSelections: snapshot.quotes.userSelections.slice(),
            ...(snapshot.quotes.selectionEntries
              ? { selectionEntries: snapshot.quotes.selectionEntries.map((entry) => ({ ...entry })) }
              : {}),
            ...(snapshot.quotes.replyToEntryId ? { replyToEntryId: snapshot.quotes.replyToEntryId } : {}),
            ...(snapshot.quotes.quoteText ? { quoteText: snapshot.quotes.quoteText } : {}),
            replyComments: snapshot.quotes.replyComments.slice(),
          },
        }
      : {}),
  }
}

function isEmpty(snapshot: SessionComposerSnapshot): boolean {
  return !snapshot.text && snapshot.attachments.length === 0 && snapshot.document.length === 0 && !(snapshot.quotes && hasComposerQuotes(snapshot.quotes))
}

/** In-memory per-session composer drafts for the life of the app process. */
export class SessionComposerDrafts {
  private readonly drafts = new Map<string, SessionComposerSnapshot>()

  stash(key: string, snapshot: SessionComposerSnapshot): void {
    if (isEmpty(snapshot)) {
      this.drafts.delete(key)
      return
    }
    this.drafts.set(key, cloneSnapshot(snapshot))
  }

  load(key: string): SessionComposerSnapshot {
    return cloneSnapshot(this.drafts.get(key) ?? EMPTY_SESSION_COMPOSER)
  }
}
