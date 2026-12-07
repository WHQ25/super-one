import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import type { MeshDevice, MeshGrantRow, MeshHeldCapability } from '@superone/shared/mesh/devices-view'
import { MeshGrantsEditor, type GrantDraftItem } from './MeshGrantsEditor'

const SELF = { key: 'aa'.repeat(32), name: 'Hangqi MacBook Pro' }
const PHONE = { key: 'cc'.repeat(32), name: 'iPhone 16 Pro' }
const NODE = { key: 'dd'.repeat(32), name: 'RTX 5090 Node' }
const STUDIO = { key: 'bb'.repeat(32), name: 'Mac Studio' }
const LONG = { key: 'ee'.repeat(32), name: 'Build Farm Ubuntu 24.04 Runner 17 (us-central1-a)' }

const ROSTER: MeshDevice[] = [
  { id: 'env-local', key: SELF.key, name: SELF.name, kind: 'desktop', presence: 'online', entry: true },
  { id: 'env-phone', key: PHONE.key, name: PHONE.name, kind: 'phone', presence: 'online', throughEntry: true },
  { id: 'env-node', key: NODE.key, name: NODE.name, kind: 'node', presence: 'online', throughEntry: true },
  { id: 'env-studio', key: STUDIO.key, name: STUDIO.name, kind: 'desktop', presence: 'online', throughEntry: true },
  { id: 'env-long', key: LONG.key, name: LONG.name, kind: 'node', presence: 'online', throughEntry: true },
]

type Member = { key: string; name: string }

function held(origin: Member, capability: string, options: { scope?: Record<string, unknown>; through?: Member[]; reachable?: boolean } = {}): MeshHeldCapability {
  const way = [origin, ...(options.through ?? []), SELF]
  return {
    origin: origin.name,
    originKey: origin.key,
    capability,
    scope: options.scope ? JSON.stringify(options.scope) : null,
    path: way.map((member) => member.name),
    pathKeys: way.map((member) => member.key),
    reachable: options.reachable !== false,
  }
}

function step(origin: Member, capability: string, options: { scope?: Record<string, unknown>; held?: boolean } = {}): MeshGrantRow {
  return {
    member: PHONE.name,
    memberFingerprint: PHONE.key,
    capability,
    scope: options.scope ? JSON.stringify(options.scope) : null,
    writtenBy: SELF.name,
    passedOn: { origin: origin.name, originKey: origin.key, path: `${origin.name} → ${SELF.name} → ${PHONE.name}`, held: options.held !== false },
  }
}

/** The editor over grants kept in memory, as the desktop keeps them. */
function Editor(props: { held: MeshHeldCapability[]; passedOn?: MeshGrantRow[]; own?: MeshGrantRow[] }) {
  const [own, setOwn] = useState<MeshGrantRow[]>(props.own ?? [])
  const [passedOn, setPassedOn] = useState<MeshGrantRow[]>(props.passedOn ?? [])
  const save = (grants: GrantDraftItem[], originMember?: string) => {
    const row = (grant: GrantDraftItem): MeshGrantRow => ({
      member: PHONE.name, memberFingerprint: PHONE.key, capability: grant.capability,
      scope: grant.scope ? JSON.stringify(grant.scope) : null, writtenBy: SELF.name,
    })
    if (!originMember) return setOwn(grants.map(row))
    const origin = ROSTER.find((member) => member.key === originMember)
    setPassedOn((current) => [
      ...current.filter((item) => item.passedOn?.originKey !== originMember),
      ...grants.map((grant) => ({
        ...row(grant),
        passedOn: { origin: origin?.name ?? originMember.slice(0, 8), originKey: originMember, path: `${origin?.name} → ${SELF.name} → ${PHONE.name}`, held: true },
      })),
    ])
  }
  return (
    <MeshGrantsEditor
      memberName={PHONE.name}
      memberFingerprint={PHONE.key}
      grants={own}
      passedOnGrants={passedOn}
      otherMembers={ROSTER}
      allGrants={[...own, ...passedOn]}
      held={props.held}
      harnessIds={['claude', 'codex']}
      busy={false}
      onSaveGrants={save}
    />
  )
}

const meta: Meta<typeof Editor> = {
  title: 'Settings/MeshGrantsEditor',
  component: Editor,
  decorators: [
    (Story) => (
      <div className="w-[380px] bg-background p-4 text-foreground">
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof Editor>

async function openPassOn(canvasElement: HTMLElement, origin?: string) {
  const canvas = within(canvasElement)
  await userEvent.click(await canvas.findByRole('button', { name: 'Advanced' }))
  await expect(await canvas.findByText('Pass On From Other Devices')).toBeInTheDocument()
  if (origin) await userEvent.click(canvas.getByRole('button', { name: new RegExp(origin) }))
  return canvas
}

/** The node grants this desktop Agent and AI Provider; both can be passed on to the phone, and nothing else is offered. */
export const HeldFromANode: Story = {
  args: { held: [held(NODE, 'agent'), held(NODE, 'ai.provider')] },
  play: async ({ canvasElement }) => {
    const canvas = await openPassOn(canvasElement, NODE.name)
    await expect(canvas.getByText(`Path: ${NODE.name} → ${SELF.name} → ${PHONE.name}`)).toBeInTheDocument()
    await expect(canvas.queryByRole('switch', { name: STUDIO.name })).not.toBeInTheDocument()
    await expect(canvas.queryByRole('switch', { name: `${NODE.name} Browser Control` })).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('switch', { name: `${NODE.name} Agent & Workspace` }))
    await expect(canvas.getByRole('switch', { name: `${NODE.name} Agent & Workspace` })).toBeChecked()
    await expect(canvas.getByRole('switch', { name: NODE.name })).toBeChecked()
    await expect(canvas.getByRole('switch', { name: `${NODE.name} AI Provider` })).not.toBeChecked()
  },
}

/** A node that just joined grants its admin only `access`: it is passed on by name, never by the switch for the whole device. */
export const HeldAccessOnly: Story = {
  args: { held: [held(NODE, 'access')] },
  play: async ({ canvasElement }) => {
    const canvas = await openPassOn(canvasElement, NODE.name)
    await expect(canvas.getByRole('switch', { name: NODE.name })).toBeDisabled()
    await userEvent.click(canvas.getByRole('switch', { name: `${NODE.name} Device & Access Admin` }))
    await expect(canvas.getByRole('switch', { name: NODE.name })).toBeChecked()
  },
}

/** The node lets this desktop run Codex sessions only: the step is written at that scope. */
export const HeldNarrowedToCodex: Story = {
  args: { held: [held(NODE, 'agent', { scope: { harness: 'codex' } })] },
  play: async ({ canvasElement }) => {
    const canvas = await openPassOn(canvasElement, NODE.name)
    await expect(canvas.getByText('Harnesses: codex')).toBeInTheDocument()
    await userEvent.click(canvas.getByRole('switch', { name: NODE.name }))
    await expect(canvas.getByRole('switch', { name: `${NODE.name} Agent & Workspace` })).toBeChecked()
  },
}

/** Everything a desktop passes on, held through one more member: the path names every member the traffic goes through. */
export const HeldThroughAnotherMember: Story = {
  args: { held: [held(NODE, '*', { through: [STUDIO] })], passedOn: [step(NODE, 'agent')] },
  play: async ({ canvasElement }) => {
    const canvas = await openPassOn(canvasElement, NODE.name)
    await expect(canvas.getByText(`Path: ${NODE.name} → ${STUDIO.name} → ${SELF.name} → ${PHONE.name}`)).toBeInTheDocument()
    await expect(canvas.getByRole('switch', { name: `${NODE.name} Agent & Workspace` })).toBeChecked()
    await expect(canvas.getByRole('switch', { name: `${NODE.name} Browser Control` })).not.toBeChecked()
    // `access` is never part of everything.
    await expect(canvas.queryByRole('switch', { name: `${NODE.name} Device & Access Admin` })).not.toBeInTheDocument()
  },
}

/** The link to the member that passes the capability on is closed: nothing was withdrawn, and the path says so. */
export const LinkClosed: Story = {
  args: { held: [held(NODE, 'agent', { reachable: false })], passedOn: [step(NODE, 'agent')] },
  play: async ({ canvasElement }) => {
    const canvas = await openPassOn(canvasElement)
    await expect(canvas.getByText(/not connected now/)).toBeInTheDocument()
    await expect(canvas.getByRole('switch', { name: NODE.name })).toBeChecked()
  },
}

/** The provider withdrew its grant: the step stays listed so it can be removed, and offers the phone nothing. */
export const NoLongerHeld: Story = {
  args: { held: [], passedOn: [step(NODE, 'agent', { held: false })] },
  play: async ({ canvasElement }) => {
    const canvas = await openPassOn(canvasElement, NODE.name)
    await expect(canvas.getByText(`This device holds nothing from ${NODE.name} now. Nothing is passed on until it does.`)).toBeInTheDocument()
    await expect(canvas.getByText('Not covered by what this device holds now')).toBeInTheDocument()
    await userEvent.click(canvas.getByRole('switch', { name: `${NODE.name} Agent & Workspace` }))
    await expect(canvas.queryByText('Pass On From Other Devices')).not.toBeInTheDocument()
  },
}

/** The provider narrowed its grant below a step already passed on. */
export const StepWiderThanHeld: Story = {
  args: { held: [held(NODE, 'agent', { scope: { harness: 'codex' } })], passedOn: [step(NODE, 'agent', { held: false })] },
  play: async ({ canvasElement }) => {
    const canvas = await openPassOn(canvasElement, NODE.name)
    await expect(canvas.getByText('Not covered by what this device holds now')).toBeInTheDocument()
  },
}

/** This device holds nothing from anyone: there is nothing to pass on, only its own capabilities. */
export const NothingHeld: Story = {
  args: { held: [] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: 'Advanced' }))
    await expect(canvas.queryByText('Pass On From Other Devices')).not.toBeInTheDocument()
  },
}

/** Several origins with long names in the narrow inspector column. */
export const ManyOriginsNarrow: Story = {
  args: {
    held: [held(NODE, 'agent'), held(STUDIO, '*'), held(LONG, 'agent', { scope: { harness: ['codex', 'claude'] }, through: [STUDIO] })],
    passedOn: [step(LONG, 'agent', { scope: { harness: ['codex', 'claude'] } })],
  },
  decorators: [
    (Story) => (
      <div className="w-[280px]">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = await openPassOn(canvasElement, LONG.name.slice(0, 10))
    await expect(canvas.getByText('Harnesses: codex, claude')).toBeInTheDocument()
  },
}
