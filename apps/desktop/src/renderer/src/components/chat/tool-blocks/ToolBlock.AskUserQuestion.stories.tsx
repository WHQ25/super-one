import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ReactNode } from 'react'
import { NestedToolContext } from './nested-tool-context'
import { ToolBlock } from './ToolBlock'

function StoryShell({ children, width = 720 }: { children: ReactNode; width?: number }) {
  return (
    <div className="@container space-y-2" style={{ maxWidth: width }}>
      {children}
    </div>
  )
}

const meta: Meta = {
  title: 'Tool UI/General/AskUserQuestion',
  parameters: { layout: 'padded' },
  decorators: [(Story) => <StoryShell><Story /></StoryShell>],
}

export default meta
type Story = StoryObj

export const MarkdownPreview: Story = {
  name: 'Answered · Markdown preview',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      input={JSON.stringify({
        questions: [
          {
            question: 'Which pricing layout do you prefer?',
            header: 'Pricing layout',
            multiSelect: false,
            options: [
              { label: 'Three-column', description: 'Classic side-by-side tiers', preview: '## Three-column\n\n| Tier | Price |\n| --- | --- |\n| Free | $0 |\n| Pro | $19 |\n| Team | $49 |' },
              { label: 'Single-card', description: 'One card with a toggle', preview: '## Single-card\n\nA single pricing card with a monthly/yearly toggle.' },
            ],
          },
        ],
        answers: { 'Which pricing layout do you prefer?': 'Three-column' },
        annotations: {
          'Which pricing layout do you prefer?': {
            preview: '## Three-column\n\n| Tier | Price |\n| --- | --- |\n| Free | $0 |\n| Pro | $19 |\n| Team | $49 |',
            notes: 'Keep the Team tier highlighted',
          },
        },
        previewFormat: 'markdown',
      })}
      result={'"Which pricing layout do you prefer?"="Three-column"'}
    />
  ),
}

export const HtmlPreview: Story = {
  name: 'Answered · HTML preview',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      input={JSON.stringify({
        questions: [
          {
            question: 'Which hero style do you like?',
            header: 'Hero style',
            multiSelect: false,
            options: [
              {
                label: 'Bold gradient',
                description: 'High-contrast gradient background',
                preview: '<div style="padding:24px;border-radius:8px;background:linear-gradient(135deg,#f97316,#ec4899);color:white;font-family:sans-serif"><h2 style="margin:0 0 8px">Ship faster</h2><p style="margin:0">A bold gradient hero section.</p></div>',
              },
              {
                label: 'Minimal',
                description: 'Plain background, large type',
                preview: '<div style="padding:24px;font-family:sans-serif"><h2 style="margin:0 0 8px">Ship faster</h2><p style="margin:0;color:#666">A minimal, quiet hero section.</p></div>',
              },
            ],
          },
        ],
        answers: { 'Which hero style do you like?': 'Bold gradient' },
        annotations: {
          'Which hero style do you like?': {
            preview: '<div style="padding:24px;border-radius:8px;background:linear-gradient(135deg,#f97316,#ec4899);color:white;font-family:sans-serif"><h2 style="margin:0 0 8px">Ship faster</h2><p style="margin:0">A bold gradient hero section.</p></div>',
          },
        },
        previewFormat: 'html',
      })}
      result={'"Which hero style do you like?"="Bold gradient"'}
    />
  ),
}

/** An Other answer has no preview of its own; click an option to inspect it, click the answer to return. */
export const HtmlPreviewOtherAnswer: Story = {
  name: 'Answered · HTML preview, Other answer',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      input={JSON.stringify({
        questions: [
          {
            question: 'Which hero style do you like?',
            header: 'Hero style',
            multiSelect: false,
            options: [
              {
                label: 'Bold gradient',
                description: 'High-contrast gradient background',
                preview: '<div style="padding:24px;border-radius:8px;background:linear-gradient(135deg,#f97316,#ec4899);color:white;font-family:sans-serif"><h2 style="margin:0 0 8px">Ship faster</h2><p style="margin:0">A bold gradient hero section.</p></div>',
              },
              {
                label: 'Minimal',
                description: 'Plain background, large type',
                preview: '<div style="padding:24px;font-family:sans-serif"><h2 style="margin:0 0 8px">Ship faster</h2><p style="margin:0;color:#666">A minimal, quiet hero section.</p></div>',
              },
            ],
          },
        ],
        answers: { 'Which hero style do you like?': 'A photo of the product, no gradient' },
        previewFormat: 'html',
      })}
      result={'"Which hero style do you like?"="A photo of the product, no gradient"'}
    />
  ),
}

/** Older sessions recorded before annotations.preview existed — falls back to plain Q&A text. */
export const LegacyWithoutPreview: Story = {
  name: 'Answered · legacy without preview',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      input={JSON.stringify({
        questions: [{ question: 'Continue with the migration?', header: 'Migration', multiSelect: false, options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }] }],
        answers: { 'Continue with the migration?': 'Yes' },
      })}
      result={'"Continue with the migration?"="Yes"'}
    />
  ),
}

/**
 * Cursor has no native question tool; the host bridge `superone_ask_user_question`
 * (cursor-event-map → `canonicalizeCursorHostTool`) is presented through this same
 * row. Inputs/results below are the exact shapes that mapping produces.
 */
const CURSOR_QUESTIONS = [
  {
    question: 'Which database?',
    header: 'Database',
    multiSelect: false,
    options: [
      { label: 'Postgres', description: 'Managed instance' },
      { label: 'SQLite', description: 'Embedded file' },
    ],
  },
]

export const CursorBridgePending: Story = {
  name: 'Cursor bridge · waiting for the user',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="streaming"
      input={JSON.stringify({ questions: CURSOR_QUESTIONS })}
    />
  ),
}

export const CursorBridgeAnsweredWithNotes: Story = {
  name: 'Cursor bridge · answered with notes',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      input={JSON.stringify({
        questions: CURSOR_QUESTIONS,
        answers: { 'Which database?': 'SQLite' },
        annotations: { 'Which database?': { notes: 'Keep it embedded for the demo build' } },
      })}
      result={'"Which database?"="SQLite"'}
    />
  ),
}

export const CursorBridgeDismissed: Story = {
  name: 'Cursor bridge · dismissed (not approval)',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      input={JSON.stringify({ questions: CURSOR_QUESTIONS })}
      result="User dismissed the question without answering."
    />
  ),
}

/** Claude reports a dismissal as a permission deny, so the row must not wear the denied/error chrome. */
export const ClaudeDismissed: Story = {
  name: 'Claude · dismissed (deny wire shape)',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      isError
      input={JSON.stringify({ questions: CURSOR_QUESTIONS })}
      result="[denied] User dismissed the question"
    />
  ),
}

export const CursorBridgeInvalidInput: Story = {
  name: 'Cursor bridge · rejected input',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      isError
      input={JSON.stringify({ questions: [{ question: 'Which database?', options: [{ label: 'Postgres' }] }] })}
      result="Invalid input: questions[0].options must contain 2–4 options (got 1)."
    />
  ),
}

export const CursorBridgeNarrow: Story = {
  name: 'Cursor bridge · narrow layout',
  decorators: [(Story) => <StoryShell width={320}><Story /></StoryShell>],
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      input={JSON.stringify({
        questions: CURSOR_QUESTIONS,
        answers: { 'Which database?': 'Postgres' },
        annotations: { 'Which database?': { notes: 'Use the shared staging cluster and rotate the credentials before the release branch is cut.' } },
      })}
      result={'"Which database?"="Postgres"'}
    />
  ),
}

export const MultiQuestionTabbed: Story = {
  name: 'Answered · multi-question tabbed with descriptions and Other',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      input={JSON.stringify({
        questions: [
          {
            question: 'Which auth strategy should we use?',
            header: 'Auth',
            multiSelect: false,
            options: [
              { label: 'JWT + Refresh', description: 'Stateless access token with revocable refresh token.' },
              { label: 'Session Cookie', description: 'Server-side session state for same-origin web apps.' },
            ],
          },
          {
            question: 'Which checks should run before release?',
            header: 'Checks',
            multiSelect: true,
            options: [
              { label: 'Unit', description: 'Fast isolated test suite.' },
              { label: 'Lint', description: 'Static formatting and lint checks.' },
              { label: 'E2E', description: 'End-to-end desktop and mobile checks.' },
            ],
          },
          {
            question: 'Any migration constraints?',
            header: 'Constraints',
            multiSelect: false,
            options: [
              { label: 'Backward compatible', description: 'Keep old schema readable during rollout.' },
              { label: 'Clean rebuild', description: 'Drop local caches and recreate schema.' },
            ],
          },
        ],
        answers: {
          'Which auth strategy should we use?': 'JWT + Refresh',
          'Which checks should run before release?': 'Unit, E2E',
          'Any migration constraints?': 'Keep old columns read-only for 2 weeks',
        },
      })}
      result={'"Which auth strategy should we use?"="JWT + Refresh" "Which checks should run before release?"="Unit, E2E" "Any migration constraints?"="Keep old columns read-only for 2 weeks"'}
    />
  ),
}

export const NestedInSubagent: Story = {
  name: 'Nested in subagent (allowExpand=false)',
  decorators: [(Story) => <NestedToolContext.Provider value={{ allowExpand: false }}><Story /></NestedToolContext.Provider>],
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      input={JSON.stringify({
        questions: CURSOR_QUESTIONS,
        answers: { 'Which database?': 'Postgres' },
      })}
      result={'"Which database?"="Postgres"'}
    />
  ),
}

export const StrippedRemoteFallback: Story = {
  name: 'Remote stripped fallback (count-only questions)',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      input={JSON.stringify({ questions: [{}, {}] })}
      result={'"Which database?"="Postgres" "Which region?"="us-east-1"'}
    />
  ),
}

export const SingleQuestionRedundantHeader: Story = {
  name: 'Answered · single question with redundant prefix header hidden',
  render: () => (
    <ToolBlock
      toolName="AskUserQuestion"
      status="complete"
      input={JSON.stringify({
        questions: [
          {
            question: 'dsh UI 插件试点（PR #1–#3）已实测通过，接下来你想怎么继续？',
            header: 'dsh UI 插件试点（PR #1–#3）已实测…',
            multiSelect: false,
            options: [
              { label: '(Recommended) 先收尾试点分支并合并回 main', description: '' },
              { label: '继续推进 Phase 4 全平台插件化', description: '' },
            ],
          },
        ],
        answers: {
          'dsh UI 插件试点（PR #1–#3）已实测通过，接下来你想怎么继续？': '现在有哪些 slot 了？',
        },
      })}
      result={'"dsh UI 插件试点（PR #1–#3）已实测通过，接下来你想怎么继续？"="现在有哪些 slot 了？"'}
    />
  ),
}
