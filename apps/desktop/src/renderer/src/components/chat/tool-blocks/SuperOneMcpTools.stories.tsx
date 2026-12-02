import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ReactNode } from 'react'
import { MINIAPP_LIST_BARE_NAME } from '@superone/shared/superone-host-owned-tools'
import { ToolBlock } from './ToolBlock'
import { Note, Section } from '@/components/story-helpers'

const HIDDEN_TOOLS = new Set([
  'session_rename',
  'session_tag_list',
  'session_collab_list_agents',
  MINIAPP_LIST_BARE_NAME,
])

function StoryShell({ children, width = 760 }: { children: ReactNode; width?: number }) {
  return (
    <div className="@container space-y-5" style={{ maxWidth: width }}>
      {children}
    </div>
  )
}

function q(tool: string): string {
  return `mcp__superone__${tool}`
}

function Row({
  tool,
  input,
  status = 'complete',
  result,
  isError,
}: {
  tool: string
  input?: Record<string, unknown>
  status?: 'streaming' | 'complete'
  result?: string
  isError?: boolean
}) {
  return (
    <ToolBlock
      toolName={q(tool)}
      input={JSON.stringify(input ?? {})}
      status={status}
      result={result}
      isError={isError}
      elapsedSeconds={status === 'streaming' ? 2 : undefined}
    />
  )
}

const meta: Meta = {
  title: 'Tool UI/SuperOne MCP/Meta',
  parameters: { layout: 'padded' },
}

export default meta

type Story = StoryObj

export const Hidden: Story = {
  name: 'Hidden',
  render: () => (
    <StoryShell>
      <Note>
        These tools are hidden in chat via `isAlwaysHiddenToolBlock` and should render an
        empty row shell.
      </Note>
      {[...HIDDEN_TOOLS].map((tool) => (
        <Section key={tool} title={tool}>
          <Row tool={tool} input={{ title: 'x' }} result="{}" />
        </Section>
      ))}
    </StoryShell>
  ),
}

export const ErrorAndDenied: Story = {
  name: 'Error & denied',
  render: () => (
    <StoryShell>
      <Note>Shared denial / failure patterns for quick regression checks.</Note>
      <Section title="Denied">
        <Row tool="session_tag" input={{ add: ['tool-ui'] }} result="[denied] User denied permission" isError />
        <Row tool="config_apply" input={{ changes: [{ key: 'theme', value: 'dark' }] }} result="[denied] User denied permission" isError />
      </Section>
      <Section title="Error">
        <Row
          tool="media_generate_video"
          input={{ prompt: 'slow camera push on a city street at dusk' }}
          result={JSON.stringify({ status: 'error', message: 'provider returned 500' })}
          isError
        />
        <Row
          tool="miniapp_dev_register"
          input={{ directory: '/tmp/broken', name: 'Broken' }}
          result={JSON.stringify({ status: 'error', message: 'manifest.json not found' })}
          isError
        />
      </Section>
    </StoryShell>
  ),
}

export const BotTools: Story = {
  name: 'Bot tools · reload & secret',
  render: () => (
    <StoryShell>
      <Note>Bot self-service tool reload and masked secret request rows across lifecycle states.</Note>
      <Section title="bot_tools_reload · streaming / live / pending rebuild / error">
        <Row tool="bot_tools_reload" input={{ scope: 'mcp' }} status="streaming" />
        <Row
          tool="bot_tools_reload"
          input={{ scope: 'all' }}
          result={JSON.stringify({
            ok: true,
            status: 'reloaded',
            mode: 'live',
            added: ['server:github', 'skill:triage'],
            removed: [],
            servers: [{ name: 'github', status: 'connected', tools: ['search_code', 'get_issue'] }],
            skills: ['triage'],
            apps: [],
            cliTools: ['gh-helper'],
          })}
        />
        <Row
          tool="bot_tools_reload"
          input={{ scope: 'mcp', continueWith: 'Test GitHub MCP' }}
          result={JSON.stringify({
            ok: true,
            status: 'pending_reload',
            mode: 'rebuild',
            added: ['server:github'],
            removed: [],
            servers: [{ name: 'github', status: 'pending' }],
            skills: [],
            apps: [],
            cliTools: [],
          })}
        />
        <Row
          tool="bot_tools_reload"
          input={{ scope: 'mcp' }}
          result={JSON.stringify({
            ok: false,
            status: 'failed',
            mode: 'live',
            added: [],
            removed: [],
            servers: [{ name: 'github', status: 'failed', error: 'spawn ENOENT' }],
            skills: [],
            apps: [],
            cliTools: [],
            error: 'github: spawn ENOENT',
          })}
          isError
        />
      </Section>
      <Section title="bot_request_secret · streaming / saved / ready / rejected">
        <Row tool="bot_request_secret" input={{ name: 'github_token', label: 'GitHub Token' }} status="streaming" />
        <Row
          tool="bot_request_secret"
          input={{ name: 'github_token', label: 'GitHub Token' }}
          result={JSON.stringify({ status: 'saved', name: 'github_token', ref: '${superone:secret:github_token}' })}
        />
        <Row
          tool="bot_request_secret"
          input={{ name: 'github_token', label: 'GitHub Token' }}
          result={JSON.stringify({ status: 'already_exists', name: 'github_token', ref: '${superone:secret:github_token}' })}
        />
        <Row
          tool="bot_request_secret"
          input={{ name: 'github_token', label: 'GitHub Token' }}
          result={JSON.stringify({ status: 'rejected', feedback: 'Not right now' })}
        />
      </Section>
    </StoryShell>
  ),
}
