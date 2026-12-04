import { create } from 'zustand'

export type PendingMessageJump =
  | { kind: 'session'; sessionId: string; messageId: string; nonce: number }
  | { kind: 'room'; roomId: string; messageId: string; nonce: number }

interface MessageJumpState {
  pending: PendingMessageJump | null
  nonce: number
  requestSessionMessageJump: (sessionId: string, messageId: string) => void
  requestRoomMessageJump: (roomId: string, messageId: string) => void
  clearJump: (nonce?: number) => void
}

export const useMessageJumpStore = create<MessageJumpState>((set, get) => ({
  pending: null,
  nonce: 0,

  requestSessionMessageJump: (sessionId, messageId) => {
    const nextNonce = get().nonce + 1
    set({
      nonce: nextNonce,
      pending: { kind: 'session', sessionId, messageId, nonce: nextNonce },
    })
  },

  requestRoomMessageJump: (roomId, messageId) => {
    const nextNonce = get().nonce + 1
    set({
      nonce: nextNonce,
      pending: { kind: 'room', roomId, messageId, nonce: nextNonce },
    })
  },

  clearJump: (nonce) => {
    const current = get().pending
    if (!current) return
    if (nonce !== undefined && current.nonce !== nonce) return
    set({ pending: null })
  },
}))
