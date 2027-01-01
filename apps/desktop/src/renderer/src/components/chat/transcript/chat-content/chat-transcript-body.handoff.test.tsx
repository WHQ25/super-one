/** @vitest-environment jsdom */

import { createRef, useImperativeHandle, type ReactNode, type Ref, type RefObject } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'
import { transcriptView } from '@superone/shared/transcript-segments'
import { createDefaultProjectState, useChatStore } from '@/stores/chat'
import type { VirtualTranscriptHandle, VirtualTranscriptItem } from '../VirtualTranscriptList'

const mocks = vi.hoisted(() => ({
  section: { fromTop: 54, itemHeight: 54 } as { fromTop: number; itemHeight: number } | null,
  mountCount: 0,
  lastItemIds: [] as string[],
}))

vi.mock('../SessionHandoffDivider', () => ({
  SessionHandoffDividerView: ({ predecessorId, className }: { predecessorId: string; className?: string }) => (
    <div data-testid="session-handoff-divider" data-predecessor={predecessorId} className={className} />
  ),
  usePredecessorTranscript: () => ({
    loading: false,
    error: null,
    messages: [],
    loaded: true,
    title: 'Previous Session',
    retry: vi.fn(),
  }),
}))

vi.mock('../ChatMessage', () => ({
  ChatMessage: ({ message }: { message: ChatMessage }) => (
    <div data-testid="plain-chat-message">{message.id}</div>
  ),
  CompactingIndicator: () => null,
  CompactIndicator: () => null,
  parseCompactMarker: () => null,
  parseTurnMetaMarker: () => null,
  isRedundantTurnSummaryMarker: () => false,
  TurnMetaIndicator: () => null,
  RecappingIndicator: () => null,
}))

vi.mock('../../chat-suggestions/ChatSuggestions', () => ({
  ChatSuggestions: () => <div data-testid="chat-suggestions" />,
}))

vi.mock('../SessionProviderState', () => ({
  SessionProviderState: () => null,
}))

vi.mock('../ChatScrollIndicator', () => ({
  ChatScrollIndicator: () => null,
}))

vi.mock('../RemoteTranscriptChrome', () => ({
  RemoteTranscriptChrome: () => null,
  RemoteTranscriptEdges: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

vi.mock('../../SelectionContextMenu', () => ({
  SelectionContextMenuZone: ({ children, className }: { children: ReactNode; className?: string }) => (
    <div data-testid="selection-zone" style={{ paddingTop: 16, paddingBottom: 16 }} className={className}>
      {children}
    </div>
  ),
}))

vi.mock('@superone/ui/components/ui/scroll-area', () => ({
  ScrollArea: ({ children, viewportRef }: { children: ReactNode; viewportRef: RefObject<HTMLDivElement | null> }) => (
    <div ref={viewportRef} data-testid="scroll-viewport">{children}</div>
  ),
}))

vi.mock('../VirtualTranscriptList', async () => {
  const React = await import('react')
  return {
    VIRTUAL_ROW_GAP: 6,
    VirtualTranscriptList: ({
      items,
      apiRef,
    }: {
      items: readonly VirtualTranscriptItem[]
      apiRef: Ref<VirtualTranscriptHandle>
    }) => {
      React.useEffect(() => {
        mocks.mountCount += 1
      }, [])
      mocks.lastItemIds = items.map((item) => item.id)
      useImperativeHandle(apiRef, () => ({
        jumpTo: vi.fn(),
        topOf: () => null,
        sectionHeightFrom: (id: string) => (id.startsWith('handoff-divider:') ? mocks.section : null),
      }), [])
      return (
        <div data-virtual-transcript="">
          {items.map((item) => (
            <div key={item.id} data-virtual-message={item.id}>{item.content}</div>
          ))}
        </div>
      )
    },
  }
})

import { ChatTranscriptBody } from './chat-transcript-body'

const PROJECT = '/repo'
const SESSION_ID = 'next-1'
const PREV_ID = 'prev-1'

function makeMessage(id: string): ChatMessage {
  return {
    id,
    role: 'user',
    status: 'complete',
    providerId: 'claude',
    createdAt: '2026-01-01T00:00:00.000Z',
    content: [{ type: 'text', text: id }],
  }
}

function Body({
  messages,
  viewportRef,
}: {
  messages: ChatMessage[]
  viewportRef: RefObject<HTMLDivElement | null>
}) {
  const { rows } = transcriptView(messages)
  return (
    <ChatTranscriptBody
      displayedSessionId={SESSION_ID}
      scrollViewportRef={viewportRef}
      transcriptRef={createRef()}
      showScrollButton={false}
      liquidGlass={false}
      displayMessages={messages}
      rows={rows}
      dateSeparatorAt={new Map()}
      modelCatalog={[]}
      outline={[]}
      messageTop={() => null}
      jumpToMessage={vi.fn()}
      historyHydrated
      hasRealtimeTimeline={false}
      sessionStatus="idle"
      awaitingAssistantReply={false}
      apiRetry={null}
      sideChatParentId={null}
      continuedFrom={PREV_ID}
      realtimeStarting={false}
      awaitingRealtimeTimeline={false}
      draftMode={false}
      onRetry={vi.fn()}
      queuedMessages={[]}
      canStartCodexQueue={false}
      canSteerQueue={false}
      queueTarget={undefined}
      startQueuedMessages={vi.fn()}
      steerQueuedMessage={vi.fn()}
      editQueuedMessage={vi.fn()}
      deleteQueuedMessage={vi.fn()}
      isCompacting={false}
      compactingStartedAt={null}
      compactError={null}
      dismissCompactError={vi.fn()}
      isRecapping={false}
    />
  )
}

beforeEach(() => {
  mocks.mountCount = 0
  mocks.lastItemIds = []
  mocks.section = { fromTop: 54, itemHeight: 54 }
  const project = createDefaultProjectState()
  project._activeSessionId = SESSION_ID
  useChatStore.setState({
    activeProject: PROJECT,
    projectSessions: { [PROJECT]: project },
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ChatTranscriptBody handoff floor', () => {
  it('keeps the transcript list and divider mounted across the first send and pins the divider with a trailing spacer', () => {
    const viewportRef = createRef<HTMLDivElement>()
    const clientHeightSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800)
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-virtual-transcript')) return new DOMRect(0, 16, 640, 100)
      if (this.hasAttribute('data-handoff-spacer')) return new DOMRect(0, 132, 640, 0)
      return new DOMRect(0, 0, 640, 800)
    })

    const { container, rerender } = render(<Body messages={[]} viewportRef={viewportRef} />)

    expect(screen.getByTestId('chat-suggestions')).toBeInTheDocument()
    expect(screen.getByTestId('session-handoff-divider')).toBeInTheDocument()
    expect(mocks.lastItemIds).toEqual([`handoff-divider:${PREV_ID}`, `handoff-empty:${SESSION_ID}`])
    expect(mocks.mountCount).toBe(1)

    const spacer = container.querySelector('[data-handoff-spacer]') as HTMLElement
    expect(spacer.style.height).toBe('0px')
    const emptyBody = container.querySelector(`[data-virtual-message="handoff-empty:${SESSION_ID}"] > div`) as HTMLElement
    expect(emptyBody.style.height).toBe('708px')

    mocks.section = { fromTop: 114, itemHeight: 54 }
    rerender(<Body messages={[makeMessage('u-1')]} viewportRef={viewportRef} />)

    expect(mocks.mountCount).toBe(1)
    expect(screen.queryByTestId('chat-suggestions')).toBeNull()
    expect(mocks.lastItemIds).toEqual([`handoff-divider:${PREV_ID}`, 'u-1'])
    expect(spacer.style.height).toBe('654px')

    mocks.section = { fromTop: 820, itemHeight: 54 }
    rerender(<Body messages={[makeMessage('u-1'), makeMessage('u-2')]} viewportRef={viewportRef} />)
    expect(spacer.style.height).toBe('0px')

    clientHeightSpy.mockRestore()
    rectSpy.mockRestore()
  })
})
