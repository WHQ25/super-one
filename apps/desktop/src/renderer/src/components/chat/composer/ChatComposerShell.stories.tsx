import { PNG_ATTACHMENT } from '@superone/shared/test-fixtures/attachments'
import type { Meta, StoryObj } from '@storybook/react'
import { useEffect, useEffectEvent, useState } from 'react'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore, type ImageEditDraft, type PerSessionState } from '@/stores/chat'
import { useAppStore } from '@/stores/app'
import { ChatComposerShell } from './ChatComposerShell'
import { plainTextToTiptapDoc } from '@/lib/composer/plain-text-to-tiptap-doc'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'
import { TooltipProvider } from '@superone/ui/components/ui/tooltip'
import { Toaster } from 'sonner'
import i18n from 'i18next'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { MountAfterSeed } from '../__fixtures__/mount-after-seed'

/** Mocks every story in this file uses; registered per story because the preview resets them. */
function mockStoryIpc(): void {
  mockIpc('app', 'getMediaServerPort', async () => 6006)
  mockIpc('app', 'getGitInfo', async () => null)
  mockIpc('app', 'collaborationMailbox', Object.assign(() => {}, { list: async () => [], onChanged: () => () => {} }))
  for (const method of ['listPlatforms', 'listCredentials', 'listBindings', 'claudeListAccounts']) mockIpc('app', method, async () => [])
  mockIpc('app', 'getScheduledSend', async () => null)
}

const projectPath = '/storybook/shared-draft'
const sessionId = 'draft-preview'
function updateDraft(fields: Partial<PerSessionState>) {
  useChatStore.setState((state) => {
    const project = state.projectSessions[projectPath]
    if (!project) return state
    return { projectSessions: { ...state.projectSessions, [projectPath]: {
      ...project, _sessions: { ...project._sessions, [sessionId]: { ...project._sessions[sessionId], ...fields } },
    } } }
  })
}

/** An edit the AI image editor handed over: the original, then the prompt with each change as an inline chip. */
const IMAGE_EDIT: ImageEditDraft = {
  id: 'edit',
  imageName: 'street.png',
  originalAttachmentId: 'original',
  intro: 'Edit "street.png" (1024×1536 px). Change only what is described below and keep everything else exactly as it is.',
  changes: [
    { id: '0', kind: 'move', label: 'Move Buildings', name: 'target 1', text: 'Target 1: "Buildings" at [40, 30, 840, 830]\n- Move it 420 px right.' },
    { id: '1', kind: 'remove', label: 'Remove Vending Machines Next to the Ramen Shop Entrance', name: 'target 2', text: 'Target 2: "Vending Machines" at [36, 800, 220, 1030]\n- Remove it and fill the area so it matches the surroundings.' },
    { id: '2', kind: 'mask', label: 'Masked Area', name: 'the masked area', text: 'Mask: "street-ai-mask.png" is the same size as the original.' },
  ],
  ignored: [],
}
const editChip = (index: number) => {
  const change = IMAGE_EDIT.changes[index]!
  return { type: 'imageEdit', attrs: { editId: IMAGE_EDIT.id, changeId: change.id, kind: change.kind, label: change.label, name: change.name } }
}

function DraftPreview({ narrow = false, busy = false, failure = false, attachmentFailure, pasteOnly = false, imageEdit = false }: { narrow?: boolean; busy?: boolean; failure?: boolean; pasteOnly?: boolean; attachmentFailure?: 'invalid' | 'save'; imageEdit?: boolean }) {
  const [ready, setReady] = useState(false)
  const [editorKey, setEditorKey] = useState(0)
  const [text, setText] = useState('Review the mobile draft layout and keep desktop edits visible.\nInclude the saved attachment and inline references.')
  const locked = useChatStore((state) => !!state.projectSessions[projectPath]?._sessions[sessionId]?.draftRemoteDeviceId)
  // The mobile draft seeds from whatever the textarea holds when the fixture (re)installs.
  const currentText = useEffectEvent(() => text)
  useEffect(() => {
    const previous = useChatStore.getState()
    const oldCatalog = useAppStore.getState().harnessCatalog
    const environment = window.environment
    const timer = setTimeout(() => {
      const project = createDefaultProjectState()
      const session = createDefaultPerSessionState()
      const text = currentText()
      Object.assign(session, { draftId: 'shared-draft', draftText: text, draftJson: plainTextToTiptapDoc(text), draftRemoteDeviceId: attachmentFailure ? null : 'phone', ...(attachmentFailure ? { attachments: [{ ...PNG_ATTACHMENT, id: 'image', ...(attachmentFailure === 'invalid' ? { base64: 'invalid' } : {}) }] } : {}) })
      if (pasteOnly) Object.assign(session, {
        draftText: '', draftRemoteDeviceId: null,
        draftJson: { type: 'doc', content: [{ type: 'paragraph', content: [
          { type: 'pasteChip', attrs: { text: 'First pasted line\nSecond pasted line\nThird pasted line\nFourth pasted line' } },
        ] }] },
      })
      if (imageEdit) Object.assign(session, {
        draftText: '', draftRemoteDeviceId: null,
        attachments: [{ ...PNG_ATTACHMENT, id: 'original', name: 'street.png' }],
        imageEdits: [IMAGE_EDIT],
        draftJson: { type: 'doc', content: [{ type: 'paragraph', content: [
          { type: 'attachment', attrs: { id: 'original' } },
          editChip(0), { type: 'text', text: ' 挪到路口，' }, editChip(1), { type: 'text', text: ' 去掉，' }, editChip(2), { type: 'text', text: ' 改成晴朗的夜景' },
        ] }] },
      })
      useChatStore.setState({ activeProject: projectPath, projectSessions: {
        ...useChatStore.getState().projectSessions,
        [projectPath]: { ...project, _activeSessionId: sessionId, _sessions: { [sessionId]: session } },
      } })
      if (attachmentFailure === 'save') useChatStore.setState({ sendMessage: async () => { updateDraft({ attachments: [] }); throw new Error('Attachment: Could not save picture.png. Retry the message.') } })
      useAppStore.setState({ harnessCatalog: null })
      const disconnectDraft = async () => {
        if (busy) return new Promise<void>(() => {})
        if (failure) throw new Error('Could not disconnect draft. Try again.')
        updateDraft({ draftRemoteDeviceId: null })
      }
      window.environment = new Proxy(environment, {
        get: (target, key) => key === 'disconnectDraft' ? disconnectDraft : Reflect.get(target, key),
      })
      setReady(true)
    }, 0)
    return () => {
      clearTimeout(timer)
      window.environment = environment
      useChatStore.setState(previous)
      useAppStore.setState({ harnessCatalog: oldCatalog })
    }
  }, [busy, failure, attachmentFailure, pasteOnly, imageEdit])
  return <div style={{ width: narrow ? 320 : 620, maxWidth: '100%' }}>
    {pasteOnly || imageEdit ? <button className="mb-5 text-sm underline" onClick={() => setEditorKey(key => key + 1)}>Reopen composer</button> : <label className="mb-5 block text-sm text-muted-foreground">Mobile draft
      <textarea aria-label="Mobile draft" className="mt-2 block w-full rounded-md border p-2 text-foreground" value={text} disabled={!locked}
        onChange={(event) => {
          setText(event.target.value)
          updateDraft({ draftText: event.target.value, draftJson: plainTextToTiptapDoc(event.target.value) })
        }} />
    </label>}
    {ready && <TooltipProvider><ChatComposerShell key={editorKey} showTodoPopup={false} /><Toaster /></TooltipProvider>}
  </div>
}

const meta = { title: 'Chat/ChatComposerShell', beforeEach: mockStoryIpc, component: ChatComposerShell, args: { showTodoPopup: false }, parameters: { layout: 'padded' } } satisfies Meta<typeof ChatComposerShell>
export default meta
type Story = StoryObj<typeof meta>
export const SharedDraft: Story = { render: () => <DraftPreview /> }
export const NarrowDraft: Story = { render: () => <DraftPreview narrow /> }
/** A saved paste chip must survive mounting and reopening an otherwise empty editor. */
export const PasteOnlyDraft: Story = {
  render: () => <DraftPreview pasteOnly />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const expectPaste = () => expect(canvasElement.querySelector('[data-paste-chip]')).not.toBeNull()
    await waitFor(expectPaste)
    await userEvent.click(canvas.getByRole('button', { name: 'Reopen composer' }))
    await waitFor(expectPaste)
  },
}
export const PasteOnlyDraftNarrow: Story = { ...PasteOnlyDraft, render: () => <DraftPreview pasteOnly narrow /> }
export const PasteOnlyDraftDark: Story = { ...PasteOnlyDraft, globals: { theme: 'dark' } }
export const PasteOnlyDraftChinese: Story = { ...PasteOnlyDraft, globals: { locale: 'zh' } }

/** An AI image edit staged in the chat input: each change an inline chip among the text, surviving a reopen. */
export const ImageEditStaged: Story = {
  render: () => <DraftPreview imageEdit />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const expectChips = () => expect(canvasElement.querySelectorAll('[data-testid="image-edit-chip"]')).toHaveLength(3)
    await waitFor(expectChips)
    await userEvent.click(canvas.getByRole('button', { name: 'Reopen composer' }))
    await waitFor(expectChips)
  },
}
export const ImageEditStagedNarrow: Story = { ...ImageEditStaged, render: () => <DraftPreview imageEdit narrow /> }
export const ImageEditStagedDark: Story = { ...ImageEditStaged, globals: { theme: 'dark' } }

export const Disconnecting: Story = { render: () => <DraftPreview busy /> }
export const DisconnectError: Story = { render: () => <DraftPreview failure /> }

export const InvalidAttachment: Story = { render: () => <DraftPreview attachmentFailure="invalid" /> }
export const AttachmentSaveRetry: Story = { render: () => <DraftPreview attachmentFailure="save" narrow /> }

type ControlOutcome = 'ok' | 'busy' | 'error'

/** Settle a mocked Disconnect/Reconnect: change hands, hang, or fail. */
function settle(outcome: ControlOutcome, apply: () => void): Promise<void> {
  if (outcome === 'busy') return new Promise<void>(() => {})
  if (outcome === 'error') return Promise.reject(new Error('The other computer is offline.'))
  apply()
  return Promise.resolve()
}

/**
 * A session another desktop started on this computer: the composer gives way
 * to "<that desktop> is controlling"; Disconnect takes it back and opens the composer.
 */
function RemoteControlledPreview({ label, narrow = false, outcome = 'ok' }: { label: string | null; narrow?: boolean; outcome?: ControlOutcome }) {
  useEffect(() => {
    const previous = useChatStore.getState()
    const project = createDefaultProjectState()
    const session = createDefaultPerSessionState()
    session.remoteController = { label }
    useChatStore.setState({ activeProject: projectPath, projectSessions: {
      ...previous.projectSessions,
      [projectPath]: { ...project, _activeSessionId: sessionId, _sessions: { [sessionId]: session } },
    } })
    // Main answers with the session's remote_control_changed event.
    mockIpc('app', 'releaseNodeHostSession', () => settle(outcome, () =>
      useChatStore.getState().handleAgentEvent({ type: 'remote_control_changed', released: true, projectPath, sessionId })))
    return () => useChatStore.setState(previous)
  }, [label, outcome])
  return <div style={{ width: narrow ? 320 : 620, maxWidth: '100%' }}>
    <MountAfterSeed><TooltipProvider><ChatComposerShell showTodoPopup={false} /><Toaster /></TooltipProvider></MountAfterSeed>
  </div>
}

export const StartedFromAnotherDevice: Story = { render: () => <RemoteControlledPreview label="MacBook Air" /> }
export const StartedFromUnnamedDevice: Story = { render: () => <RemoteControlledPreview label={null} /> }
export const StartedFromLongLabelNarrow: Story = {
  render: () => <RemoteControlledPreview label="Hangqi’s 16-inch MacBook Pro (Office, 3rd floor)" narrow />,
}

/** Disconnect takes the session back: the banner leaves and this computer's composer opens. */
export const DisconnectController: Story = {
  render: () => <RemoteControlledPreview label="MacBook Air" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: i18n.t('chat.remoteController.disconnect') }))
    await waitFor(() => expect(canvas.queryByRole('button', { name: i18n.t('chat.remoteController.disconnect') })).toBeNull())
  },
}
export const DisconnectControllerPending: Story = { render: () => <RemoteControlledPreview label="MacBook Air" outcome="busy" /> }
export const DisconnectControllerError: Story = { render: () => <RemoteControlledPreview label="MacBook Air" outcome="error" /> }

/**
 * The session waits for its previous runtime process to exit: the composer gives
 * way to that status line, and Force Quit ends the wait (the host then announces it).
 */
function RuntimeHandoffPreview({ narrow = false, outcome = 'ok', sending = false }: { narrow?: boolean; outcome?: ControlOutcome; sending?: boolean }) {
  useEffect(() => {
    const previous = useChatStore.getState()
    const project = createDefaultProjectState()
    const session = createDefaultPerSessionState()
    session.runtimeHandoffWaiting = true
    if (sending) session.status = 'streaming'
    const environment = window.environment
    const interrupt = previous.interrupt
    useChatStore.setState({ activeProject: projectPath, projectSessions: {
      ...previous.projectSessions,
      [projectPath]: { ...project, _activeSessionId: sessionId, _sessions: { [sessionId]: session } },
    } })
    window.environment = {
      ...environment,
      callSession: (() => settle(outcome, () =>
        useChatStore.getState().handleAgentEvent({ type: 'runtime_handoff', waiting: false, projectPath, sessionId }))) as typeof environment.callSession,
    }
    // Stop gives up the send: the session goes idle, which also closes the wait here.
    useChatStore.setState({ interrupt: async () => {
      useChatStore.getState().handleAgentEvent({ type: 'status_change', status: 'idle', projectPath, sessionId })
    } })
    return () => {
      window.environment = environment
      useChatStore.setState({ ...previous, interrupt })
    }
  }, [outcome, sending])
  return <div style={{ width: narrow ? 320 : 620, maxWidth: '100%' }}>
    <MountAfterSeed><TooltipProvider><ChatComposerShell showTodoPopup={false} /><Toaster /></TooltipProvider></MountAfterSeed>
  </div>
}

export const RuntimeHandoffWaiting: Story = { render: () => <RuntimeHandoffPreview /> }
export const RuntimeHandoffNarrow: Story = { render: () => <RuntimeHandoffPreview narrow /> }
export const RuntimeHandoffWhileSendingNarrow: Story = { render: () => <RuntimeHandoffPreview sending narrow /> }

/** Stop gives up the waiting send; the composer comes back. */
export const RuntimeHandoffStop: Story = {
  render: () => <RuntimeHandoffPreview sending />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: i18n.t('chat.runtimeHandoff.stop') }))
    await waitFor(() => expect(canvas.queryByRole('button', { name: i18n.t('chat.runtimeHandoff.stop') })).toBeNull())
  },
}

/** Force Quit ends the wait: the banner leaves and the composer opens. */
export const RuntimeHandoffForceQuit: Story = {
  render: () => <RuntimeHandoffPreview />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: i18n.t('chat.runtimeHandoff.forceQuit') }))
    await waitFor(() => expect(canvas.queryByRole('button', { name: i18n.t('chat.runtimeHandoff.forceQuit') })).toBeNull())
  },
}
export const RuntimeHandoffForceQuitPending: Story = {
  render: () => <RuntimeHandoffPreview outcome="busy" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const button = await canvas.findByRole('button', { name: i18n.t('chat.runtimeHandoff.forceQuit') })
    await userEvent.click(button)
    await waitFor(() => expect(button).toBeDisabled())
  },
}
export const RuntimeHandoffForceQuitError: Story = {
  render: () => <RuntimeHandoffPreview outcome="error" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: i18n.t('chat.runtimeHandoff.forceQuit') }))
    await waitFor(() => expect(canvas.getByRole('button', { name: i18n.t('chat.runtimeHandoff.forceQuit') })).toBeEnabled())
  },
}

const remoteProjectPath = 'remote:mini:/Users/vensen/super-one'

/** A session on another computer whose user took it back: "<that computer> is controlling", Reconnect drives it again. */
function ReleasedPreview({ narrow = false, outcome = 'ok' }: { narrow?: boolean; outcome?: ControlOutcome }) {
  useEffect(() => {
    const previous = useChatStore.getState()
    const project = createDefaultProjectState()
    const session = createDefaultPerSessionState()
    session.remoteControlReleased = true
    const environment = window.environment
    useChatStore.setState({ activeProject: remoteProjectPath, projectSessions: {
      ...previous.projectSessions,
      [remoteProjectPath]: { ...project, _activeSessionId: sessionId, _sessions: { [sessionId]: session } },
    } })
    window.environment = {
      ...environment,
      listItems: async () => [{ connectionId: 'mini', label: 'VensendeMac-mini' }] as Awaited<ReturnType<typeof window.environment.listItems>>,
      reclaimSessionControl: () => settle(outcome, () => {}),
    }
    return () => {
      window.environment = environment
      useChatStore.setState(previous)
    }
  }, [outcome])
  return <div style={{ width: narrow ? 320 : 620, maxWidth: '100%' }}>
    <MountAfterSeed><TooltipProvider><ChatComposerShell showTodoPopup={false} /><Toaster /></TooltipProvider></MountAfterSeed>
  </div>
}

export const TakenBackByHost: Story = { render: () => <ReleasedPreview /> }
export const TakenBackByHostNarrow: Story = { render: () => <ReleasedPreview narrow /> }
export const ReconnectPending: Story = { render: () => <ReleasedPreview outcome="busy" /> }
export const ReconnectError: Story = { render: () => <ReleasedPreview outcome="error" /> }

/** Reconnect takes control again: the banner leaves and the composer opens. */
export const Reconnect: Story = {
  render: () => <ReleasedPreview />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: i18n.t('chat.remoteController.reconnect') }))
    await waitFor(() => expect(canvas.queryByRole('button', { name: i18n.t('chat.remoteController.reconnect') })).toBeNull())
  },
}

type Holder = { kind: 'window' | 'phone' | 'controller'; label: string | null }
const controllerLease = { leaseId: 'lease-a', resource: { environmentId: 'env-b', sessionId }, holderClientId: 'client-a', generation: '1', expiresAt: '2099-01-01T00:00:00.000Z' }
const windowLease = { ...controllerLease, leaseId: 'lease-b', holderClientId: 'desktop:env-b', delegate: 'window:1', generation: '2' }

const phoneLease = { ...controllerLease, leaseId: 'lease-c', holderClientId: 'desktop:env-b', delegate: 'phone:mesh-slot', generation: '3' }

/**
 * One of this computer's sessions a controller desktop or a phone-link device
 * (a paired phone or mesh member) drives: its name and Disconnect, which ends
 * its lease and gives the session to this window.
 */
function HeldByControllerPreview({ label, kind = 'controller', narrow = false, outcome = 'ok' }: {
  label: string | null
  kind?: 'controller' | 'phone'
  narrow?: boolean
  outcome?: ControlOutcome
}) {
  useEffect(() => {
    const previous = useChatStore.getState()
    const environment = window.environment
    const project = createDefaultProjectState()
    useChatStore.setState({ activeProject: projectPath, projectSessions: {
      ...previous.projectSessions,
      [projectPath]: { ...project, _activeSessionId: sessionId, _sessions: { [sessionId]: createDefaultPerSessionState() } },
    } })
    // Main's presence: the lease and who holds it.
    const changed = (lease: typeof controllerLease, holder: Holder) =>
      useChatStore.getState().handleAgentEvent({ type: 'session_control_changed', projectPath, sessionId, lease, holder, harnessId: 'claude' })
    changed(kind === 'phone' ? phoneLease : controllerLease, { kind, label })
    window.environment = { ...environment, disconnectSessionController: () => settle(outcome, () => changed(windowLease, { kind: 'window', label: null })) }
    return () => {
      window.environment = environment
      useChatStore.setState(previous)
    }
  }, [label, kind, outcome])
  return <div style={{ width: narrow ? 320 : 620, maxWidth: '100%' }}>
    <MountAfterSeed><TooltipProvider><ChatComposerShell showTodoPopup={false} /><Toaster /></TooltipProvider></MountAfterSeed>
  </div>
}

export const HeldByPhoneLinkDevice: Story = { render: () => <HeldByControllerPreview kind="phone" label="Studio Mac" /> }
export const HeldByUnnamedPhone: Story = { render: () => <HeldByControllerPreview kind="phone" label={null} /> }
export const HeldByPhoneLinkDeviceChinese: Story = { ...HeldByPhoneLinkDevice, globals: { locale: 'zh' } }
export const HeldByPhoneLinkDeviceDark: Story = { ...HeldByPhoneLinkDevice, globals: { theme: 'dark' } }
/** Disconnect a phone-link holder: this window takes the session and its composer opens. */
export const DisconnectHeldPhone: Story = {
  render: () => <HeldByControllerPreview kind="phone" label="Studio Mac" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText(i18n.t('chat.remoteController.controlling', { label: 'Studio Mac' }))).toBeTruthy()
    await userEvent.click(await canvas.findByRole('button', { name: i18n.t('chat.remoteController.disconnect') }))
    await waitFor(() => expect(canvas.queryByRole('status')).toBeNull())
  },
}
export const HeldByController: Story = { render: () => <HeldByControllerPreview label="MacBook Air" /> }
export const HeldByUnnamedController: Story = { render: () => <HeldByControllerPreview label={null} /> }
export const HeldByControllerLongLabelNarrow: Story = {
  render: () => <HeldByControllerPreview label="Hangqi’s 16-inch MacBook Pro (Office, 3rd floor)" narrow />,
}
export const DisconnectHeldControllerPending: Story = { render: () => <HeldByControllerPreview label="MacBook Air" outcome="busy" /> }
export const DisconnectHeldControllerError: Story = { render: () => <HeldByControllerPreview label="MacBook Air" outcome="error" /> }

/** Disconnect: this window takes the session and its composer opens. */
export const DisconnectHeldController: Story = {
  render: () => <HeldByControllerPreview label="MacBook Air" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: i18n.t('chat.remoteController.disconnect') }))
    await waitFor(() => expect(canvas.queryByRole('status')).toBeNull())
  },
}

/**
 * A session on another computer that someone there drives: that computer's
 * window yields to Take over; its phone or another controller is shown read-only.
 */
function HeldOnHostPreview({ holder, narrow = false, outcome = 'ok' }: { holder: Holder; narrow?: boolean; outcome?: ControlOutcome }) {
  useEffect(() => {
    const previous = useChatStore.getState()
    const project = createDefaultProjectState()
    const environment = window.environment
    useChatStore.setState({ activeProject: remoteProjectPath, projectSessions: {
      ...previous.projectSessions,
      [remoteProjectPath]: { ...project, _activeSessionId: sessionId, _sessions: { [sessionId]: createDefaultPerSessionState() } },
    } })
    // The host's stream says who drives the session there.
    useChatStore.getState().handleAgentEvent({ type: 'session_control_holder', holder, projectPath: remoteProjectPath, sessionId })
    window.environment = {
      ...environment,
      listItems: async () => [{ connectionId: 'mini', label: 'VensendeMac-mini' }] as Awaited<ReturnType<typeof window.environment.listItems>>,
      reclaimSessionControl: () => settle(outcome, () => {}),
    }
    return () => {
      window.environment = environment
      useChatStore.setState(previous)
    }
  }, [holder, outcome])
  return <div style={{ width: narrow ? 320 : 620, maxWidth: '100%' }}>
    <MountAfterSeed><TooltipProvider><ChatComposerShell showTodoPopup={false} /><Toaster /></TooltipProvider></MountAfterSeed>
  </div>
}

const hostWindow: Holder = { kind: 'window', label: null }
export const UsedOnHost: Story = { render: () => <HeldOnHostPreview holder={hostWindow} /> }
export const UsedOnHostNarrow: Story = { render: () => <HeldOnHostPreview holder={hostWindow} narrow /> }
export const TakeOverPending: Story = { render: () => <HeldOnHostPreview holder={hostWindow} outcome="busy" /> }
export const TakeOverError: Story = { render: () => <HeldOnHostPreview holder={hostWindow} outcome="error" /> }

/** Take over: the banner leaves and this computer's composer opens. */
export const TakeOver: Story = {
  render: () => <HeldOnHostPreview holder={hostWindow} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: i18n.t('chat.remoteController.takeOver') }))
    await waitFor(() => expect(canvas.queryByRole('status')).toBeNull())
  },
}

const hostPhone: Holder = { kind: 'phone', label: 'Vensen’s iPhone' }
const unnamedPhone: Holder = { kind: 'phone', label: null }
const longPhone: Holder = { kind: 'phone', label: 'Vensen’s iPhone 16 Pro Max (personal, the one with the cracked case)' }
const otherController: Holder = { kind: 'controller', label: 'Studio iMac' }
export const HeldByHostPhone: Story = { render: () => <HeldOnHostPreview holder={hostPhone} /> }
export const HeldByUnnamedHostPhone: Story = { render: () => <HeldOnHostPreview holder={unnamedPhone} /> }
export const HeldByHostPhoneLongLabelNarrow: Story = { render: () => <HeldOnHostPreview holder={longPhone} narrow /> }
export const HeldByAnotherController: Story = { render: () => <HeldOnHostPreview holder={otherController} /> }

const routedLease = { ...controllerLease, leaseId: 'lease-d', resource: { environmentId: 'env-mini', sessionId }, holderClientId: 'client-desk', delegate: 'phone:mesh-slot', generation: '4' }

/**
 * A session on another computer driven by a phone-link device through this
 * one: that host sees this computer holding it, so this computer names the
 * device and offers Disconnect, which ends its routed lease.
 */
function RoutedPhonePreview({ label, outcome = 'ok' }: { label: string | null; outcome?: ControlOutcome }) {
  useEffect(() => {
    const previous = useChatStore.getState()
    const project = createDefaultProjectState()
    const environment = window.environment
    useChatStore.setState({ activeProject: remoteProjectPath, projectSessions: {
      ...previous.projectSessions,
      [remoteProjectPath]: { ...project, _activeSessionId: sessionId, _sessions: { [sessionId]: createDefaultPerSessionState() } },
    } })
    const changed = (lease: typeof routedLease | null, holder?: Holder) => useChatStore.getState().handleAgentEvent({
      type: 'session_control_changed', projectPath: remoteProjectPath, sessionId, lease, ...(holder ? { holder } : {}), harnessId: 'claude' })
    changed(routedLease, { kind: 'phone', label })
    // The host names nobody: this computer holds the session there.
    useChatStore.getState().handleAgentEvent({ type: 'session_control_holder', holder: null, projectPath: remoteProjectPath, sessionId })
    window.environment = { ...environment, disconnectSessionController: () => settle(outcome, () => changed(null)) }
    return () => {
      window.environment = environment
      useChatStore.setState(previous)
    }
  }, [label, outcome])
  return <div style={{ width: 620, maxWidth: '100%' }}>
    <MountAfterSeed><TooltipProvider><ChatComposerShell showTodoPopup={false} /><Toaster /></TooltipProvider></MountAfterSeed>
  </div>
}

export const RoutedPhoneOnHost: Story = { render: () => <RoutedPhonePreview label="Studio Mac" /> }
export const RoutedUnnamedPhoneOnHost: Story = { render: () => <RoutedPhonePreview label={null} /> }
export const RoutedPhoneDisconnectError: Story = { render: () => <RoutedPhonePreview label="Studio Mac" outcome="error" /> }

type Catalog = NonNullable<ReturnType<typeof useAppStore.getState>['harnessCatalog']>
const claudeOn: Catalog = [{ id: 'claude', enabled: true, state: 'ready' }]
const claudeOff: Catalog = [{ id: 'claude', enabled: false, state: 'disabled' }]

/**
 * A Claude session whose harness may be off. The catalog that counts is the
 * session's machine's: this desktop's for its own projects, the node's
 * descriptor (`nodeHarnessIds`) for a node's.
 */
function HarnessGatePreview({ local, nodeHarnessIds, narrow = false }: { local: Catalog; nodeHarnessIds?: string[]; narrow?: boolean }) {
  useEffect(() => {
    const previous = useChatStore.getState()
    const oldCatalog = useAppStore.getState().harnessCatalog
    const environment = window.environment
    const path = nodeHarnessIds ? remoteProjectPath : projectPath
    const project = createDefaultProjectState()
    const session = createDefaultPerSessionState()
    session.sessionProvider = 'claude'
    useChatStore.setState({ activeProject: path, projectSessions: {
      ...previous.projectSessions,
      [path]: { ...project, _activeSessionId: sessionId, _sessions: { [sessionId]: session } },
    } })
    useAppStore.setState({ harnessCatalog: local })
    // The composer calls more of the environment than this story pins down; the rest stay mocked.
    const listItems = async () => [{ connectionId: 'mini', label: 'VensendeMac-mini', capabilities: { harnessIds: nodeHarnessIds ?? [] } }]
    window.environment = new Proxy(environment, {
      get: (target, key) => key === 'listItems' ? listItems : Reflect.get(target, key),
    })
    return () => {
      window.environment = environment
      useChatStore.setState(previous)
      useAppStore.setState({ harnessCatalog: oldCatalog })
    }
  }, [local, nodeHarnessIds])
  return <div style={{ width: narrow ? 320 : 620, maxWidth: '100%' }}>
    <MountAfterSeed><TooltipProvider><ChatComposerShell showTodoPopup={false} /><Toaster /></TooltipProvider></MountAfterSeed>
  </div>
}

/** Off on this desktop: read-only, with Re-enable into Settings → Harnesses. */
export const HarnessDisabledHere: Story = {
  render: () => <HarnessGatePreview local={claudeOff} />,
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole('button', { name: /Re-enable/ })
  },
}
export const HarnessDisabledHereNarrow: Story = { render: () => <HarnessGatePreview local={claudeOff} narrow /> }

/** Off on the node though on here: read-only, and nothing here can turn it on. */
export const HarnessDisabledOnNode: Story = {
  render: () => <HarnessGatePreview local={claudeOn} nodeHarnessIds={['codex']} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await canvas.findByText(/READ ONLY/)
    expect(canvas.queryByRole('button', { name: /Re-enable/ })).toBeNull()
  },
}

/** Off here but running on the node: the node's session stays writable. */
export const HarnessRunsOnNodeOnly: Story = {
  render: () => <HarnessGatePreview local={claudeOff} nodeHarnessIds={['claude']} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await waitFor(() => expect(canvasElement.querySelector('.ProseMirror')).not.toBeNull())
    expect(canvas.queryByText(/READ ONLY/)).toBeNull()
  },
}

function HarnessUpgradePreview({ narrow = false }: { narrow?: boolean }) {
  useEffect(() => {
    const previous = useChatStore.getState()
    const oldCatalog = useAppStore.getState().harnessCatalog
    const originalApp = window.app
    let upgraded = false
    const listeners = new Set<(event: { harnessId: 'acp-antigravity'; phase: 'start' | 'output' | 'done' | 'error'; data?: string; exitCode?: number }) => void>()
    const project = createDefaultProjectState()
    const session = createDefaultPerSessionState()
    session.sessionProvider = 'acp-antigravity'
    session.acpAgentId = 'antigravity'
    useChatStore.setState({
      activeProject: projectPath,
      projectSessions: {
        ...previous.projectSessions,
        [projectPath]: { ...project, _activeSessionId: sessionId, _sessions: { [sessionId]: session } },
      },
    })
    useAppStore.setState({
      harnessCatalog: [
        { id: 'acp-antigravity', enabled: true, state: 'incompatible', runtimeVersion: '1.5.3' },
      ],
    })
    window.app = new Proxy(originalApp, {
      get: (target, key) => {
        if (key === 'listHarnesses') {
          return async () => [
            {
              id: 'acp-antigravity',
              enabled: true,
              state: upgraded ? 'ready' : 'incompatible',
              runtimeVersion: upgraded ? '1.5.18' : '1.5.3',
              runtimeSource: 'external',
              requiresAuth: false,
            },
          ]
        }
        if (key === 'onHarnessCliInstallEvent') {
          return (cb: (event: { harnessId: 'acp-antigravity'; phase: 'start' | 'output' | 'done' | 'error'; data?: string; exitCode?: number }) => void) => {
            listeners.add(cb)
            return () => listeners.delete(cb)
          }
        }
        if (key === 'installHarnessCli') {
          return async () => {
            for (const cb of listeners) cb({ harnessId: 'acp-antigravity', phase: 'start' })
            for (const cb of listeners) cb({ harnessId: 'acp-antigravity', phase: 'output', data: 'Downloading Antigravity CLI 1.5.18...\n' })
            await new Promise((r) => setTimeout(r, 400))
            for (const cb of listeners) cb({ harnessId: 'acp-antigravity', phase: 'output', data: 'Installed agy 1.5.18 to ~/.local/bin/agy\n' })
            await new Promise((r) => setTimeout(r, 200))
            upgraded = true
            for (const cb of listeners) cb({ harnessId: 'acp-antigravity', phase: 'done', exitCode: 0 })
            return { ok: true, harnessId: 'acp-antigravity', exitCode: 0 }
          }
        }
        return Reflect.get(target, key)
      },
    })
    return () => {
      window.app = originalApp
      useChatStore.setState(previous)
      useAppStore.setState({ harnessCatalog: oldCatalog })
    }
  }, [])
  return (
    <div style={{ width: narrow ? 340 : 680, maxWidth: '100%' }}>
      <MountAfterSeed><TooltipProvider><ChatComposerShell showTodoPopup={false} /><Toaster /></TooltipProvider></MountAfterSeed>
    </div>
  )
}

export const HarnessIncompatibleUpgrade: Story = {
  render: () => <HarnessUpgradePreview />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await canvas.findByTestId('harness-upgrade-composer')
    expect(canvasElement.querySelector('.ProseMirror')).toBeNull()
  },
}
