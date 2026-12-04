import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, type ReactNode } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import { AskUserQuestionPrompt } from './AskUserQuestionPrompt'
import { useChatStore } from '@/stores/chat'
import type { AskUserQuestionRequest } from '@superone/shared/agent-types'
import { mockIpc } from '../../../../../../.storybook/mock-ipc'

/** Mocks every story in this file uses; registered per story because the preview resets them. */
function mockStoryIpc(): void {
  mockIpc('app', 'getMediaServerPort', async () => 6006)
}

function StoryShell({ children, width = 720 }: { children: ReactNode; width?: number }) {
  return (
    <div className="@container" style={{ maxWidth: width }}>
      {children}
    </div>
  )
}

function SeedQuestion({ request }: { request: AskUserQuestionRequest | null }) {
  useEffect(() => {
    const apply = (): void => {
      useChatStore.setState((s) => {
        const projectId = s.activeProject
        if (!projectId) return s
        const project = s.projectSessions[projectId]
        if (!project) return s
        const sid = project._activeSessionId
        if (!sid) return s
        const session = project._sessions[sid]
        if (!session) return s
        return {
          projectSessions: {
            ...s.projectSessions,
            [projectId]: {
              ...project,
              _sessions: {
                ...project._sessions,
                [sid]: { ...session, pendingQuestion: request },
              },
            },
          },
        }
      })
    }
    apply()
    const t = setTimeout(apply, 0)
    return () => clearTimeout(t)
  }, [request])
  return null
}

const meta: Meta<typeof AskUserQuestionPrompt> = {
  title: 'Tool UI/General/AskUserQuestion',
  beforeEach: mockStoryIpc,
  component: AskUserQuestionPrompt,
  parameters: { layout: 'padded' },
  decorators: [(Story) => <StoryShell width={820}><Story /></StoryShell>],
}

export default meta
type Story = StoryObj<typeof AskUserQuestionPrompt>

export const OpenCodeOAuthCode: Story = {
  globals: { harness: 'opencode' },
  decorators: [(Story) => <><SeedQuestion request={{ requestId: 'superone-oauth-code', questions: [{
    header: 'Authorization code', question: 'Finish GitHub authorization in your browser and paste the authorization code here. Cancel to stop this sign-in attempt.',
    options: [], multiSelect: false,
  }] }} /><Story /></>],
}
export const OpenCodeOAuthWaiting: Story = {
  globals: { harness: 'opencode' },
  decorators: [(Story) => <><SeedQuestion request={{ requestId: 'superone-oauth-wait', questions: [{
    header: 'Finish sign-in in your browser', question: 'Complete GitHub sign-in in your browser. This request closes automatically when authorization finishes. Cancel to stop waiting.',
    options: [{ label: 'Continue waiting', description: 'Keep this attempt active.' }], multiSelect: false,
  }] }} /><Story /></>],
}

export const SingleSelect: Story = {
  name: 'Prompt · single select',
  decorators: [(Story) => (
    <>
      <SeedQuestion request={{
        requestId: 'q-single',
        questions: [{
          question: 'Which provider should bootstrap the new session?',
          header: 'Provider',
          multiSelect: false,
          options: [
            { label: 'Claude', description: 'Anthropic Claude via the Agent SDK (default).' },
            { label: 'Codex', description: 'OpenAI Codex experimental backend.' },
          ],
        }],
      }} />
      <Story />
    </>
  )],
}

export const MultiSelect: Story = {
  name: 'Prompt · multi select',
  decorators: [(Story) => (
    <>
      <SeedQuestion request={{
        requestId: 'q-multi',
        questions: [{
          question: 'Which platforms to package?',
          header: 'Platforms',
          multiSelect: true,
          options: [
            { label: 'macOS', description: 'DMG + ZIP universal binary.' },
            { label: 'Windows', description: 'NSIS installer (x64 + arm64).' },
            { label: 'Linux', description: 'AppImage (x64 + arm64).' },
          ],
        }],
      }} />
      <Story />
    </>
  )],
}

export const WithPreviews: Story = {
  name: 'Prompt · previews',
  decorators: [(Story) => (
    <>
      <SeedQuestion request={{
        requestId: 'q-preview',
        questions: [{
          question: 'Pick the changelog entry style:',
          header: 'Changelog',
          multiSelect: false,
          options: [
            {
              label: 'Conventional',
              description: 'Type-scope-subject prefix.',
              preview: '### Features\n\n- **chat**: subagent multi-color rendering\n- **mcp**: support for in-chat mini-app result template\n\n### Fixes\n\n- **ui**: remove focus ring on project selector items',
            },
            {
              label: 'Narrative',
              description: 'Prose-style summary.',
              preview: 'This release adds richer subagent rendering — each Task now picks a stable color so concurrent agents are easy to tell apart. The MCP layer learned a new in-chat mini-app result template.',
            },
            {
              label: 'Bullet List',
              description: 'Flat bullet list, no grouping.',
              preview: '- Subagent multi-color rendering\n- In-chat mini-app result template\n- Project selector focus ring removed',
            },
          ],
        }],
      }} />
      <Story />
    </>
  )],
}

/** HTML option previews: fragments written for a white page, drawn on the light paper in either theme. */
export const HtmlPreviews: Story = {
  name: 'Prompt · HTML previews',
  decorators: [(Story) => (
    <>
      <SeedQuestion request={{
        requestId: 'q-html',
        previewFormat: 'html',
        questions: [{
          question: 'Which card layout should the settings page use?',
          header: 'Layout',
          multiSelect: false,
          options: [
            { label: 'Compact', description: 'One dense card.', preview: `<div style="width:320px;font-family:system-ui;border:1px solid #cbd5e1;border-radius:8px;background:#fff"><div style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600">Compact</div><div style="padding:14px"><div style="height:10px;width:70%;background:#2563eb;border-radius:4px;margin-bottom:8px"></div><div style="height:10px;width:90%;background:#e2e8f0;border-radius:4px;margin-bottom:8px"></div><div style="height:10px;width:55%;background:#e2e8f0;border-radius:4px"></div></div></div>` },
            { label: 'Spacious', description: 'Roomier rows.', preview: `<div style="width:320px;font-family:system-ui;border:1px solid #cbd5e1;border-radius:8px;background:#fff"><div style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600">Spacious</div><div style="padding:14px"><div style="height:10px;width:70%;background:#16a34a;border-radius:4px;margin-bottom:8px"></div><div style="height:10px;width:90%;background:#e2e8f0;border-radius:4px;margin-bottom:8px"></div><div style="height:10px;width:55%;background:#e2e8f0;border-radius:4px"></div></div></div>` },
          ],
        }],
      }} />
      <Story />
    </>
  )],
}

export const MultipleQuestions: Story = {
  name: 'Prompt · multiple questions',
  decorators: [(Story) => (
    <>
      <SeedQuestion request={{
        requestId: 'q-multi-q',
        questions: [
          {
            question: 'Bump kind?',
            header: 'Bump',
            multiSelect: false,
            options: [
              { label: 'patch', description: '0.26.0 → 0.26.1' },
              { label: 'minor', description: '0.26.0 → 0.27.0' },
              { label: 'major', description: '0.26.0 → 1.0.0' },
            ],
          },
          {
            question: 'Channel?',
            header: 'Channel',
            multiSelect: false,
            options: [
              { label: 'alpha', description: 'Internal preview, GitHub prerelease=true.' },
              { label: 'beta', description: 'Wider preview ring.' },
              { label: 'public', description: 'Stable release.' },
            ],
          },
        ],
      }} />
      <Story />
    </>
  )],
}

export const NoPending: Story = {
  name: 'Prompt · no pending question',
  decorators: [(Story) => (
    <>
      <SeedQuestion request={null} />
      <Story />
    </>
  )],
}

const SUBMIT_QUESTION: AskUserQuestionRequest = {
  requestId: 'q-submitting',
  questions: [{
    question: 'Which provider should bootstrap the new session?',
    header: 'Provider',
    multiSelect: false,
    options: [
      { label: 'Claude', description: 'Anthropic Claude via the Agent SDK (default).' },
      { label: 'Codex', description: 'OpenAI Codex experimental backend.' },
    ],
  }],
}

async function answerAndSubmit(canvasElement: HTMLElement): Promise<ReturnType<typeof within>> {
  const canvas = within(canvasElement)
  await userEvent.click(await canvas.findByText('Claude'))
  await userEvent.click(await canvas.findByRole('button', { name: /submit/i }))
  return canvas
}

/** A remote host has not acknowledged the answer yet: Submit reads Submitting… and the form is locked. */
export const Submitting: Story = {
  name: 'Prompt · submitting',
  beforeEach: () => {
    mockStoryIpc()
    mockIpc('environment', 'respondSessionQuestion', () => new Promise(() => {}))
  },
  decorators: [(Story) => <><SeedQuestion request={SUBMIT_QUESTION} /><Story /></>],
  play: async ({ canvasElement }) => {
    const canvas = await answerAndSubmit(canvasElement)
    await expect(await canvas.findByRole('button', { name: /submitting/i })).toBeDisabled()
  },
}

/** The host refused the answer: the form re-enables with the selection kept and says why. */
export const SubmitFailed: Story = {
  name: 'Prompt · submit failed',
  beforeEach: () => {
    mockStoryIpc()
    mockIpc('environment', 'respondSessionQuestion', async () => { throw new Error('The machine went offline') })
  },
  decorators: [(Story) => <><SeedQuestion request={{ ...SUBMIT_QUESTION, requestId: 'q-submit-failed' }} /><Story /></>],
  play: async ({ canvasElement }) => {
    const canvas = await answerAndSubmit(canvasElement)
    await expect(await canvas.findByRole('alert')).toBeVisible()
    await expect(canvas.getByRole('button', { name: /submit/i })).toBeEnabled()
  },
}
