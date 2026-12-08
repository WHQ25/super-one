import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useState, type ReactNode } from 'react'
import { PermissionPrompt } from './PermissionPrompt'
import { useChatStore, type ChatProvider } from '@/stores/chat'
import { useSettingsStore } from '@/stores/settings'
import type { PermissionRequest } from '@superone/shared/agent-types'
import { elicitationFormRequest } from '@superone/shared/schema-form'

function StoryShell({ children, width = 720 }: { children: ReactNode; width?: number }) {
  return (
    <div className="@container" style={{ maxWidth: width }}>
      {children}
    </div>
  )
}

function SeedPermission({
  request,
  sessionProvider,
}: {
  request: PermissionRequest | null
  sessionProvider?: ChatProvider
}) {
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
                [sid]: {
                  ...session,
                  pendingPermissions: request ? [request] : [],
                  ...(sessionProvider ? { sessionProvider } : {}),
                },
              },
            },
          },
        }
      })
    }
    apply()
    const t = setTimeout(apply, 0)
    return () => clearTimeout(t)
  }, [request, sessionProvider])
  return null
}

const meta: Meta<typeof PermissionPrompt> = {
  title: 'Tool UI/General/PermissionPrompt',
  component: PermissionPrompt,
  parameters: { layout: 'padded' },
  decorators: [(Story) => <StoryShell width={820}><Story /></StoryShell>],
}

export default meta
type Story = StoryObj<typeof PermissionPrompt>

const EDIT_DIFF = [
  '@@ -42,7 +42,9 @@',
  ' export class Session {',
  '   owner: Owner = { kind: "local" }',
  '+  subscribers = new Set<string>()',
  ' ',
  '-  send(text: string) {',
  '+  send(text: string, origin: Origin) {',
  '     this.transport.send(text)',
  '   }',
].join('\n')

const OPEN_CODE_EXTERNAL: PermissionRequest = {
  requestId: 'p-opencode-external', toolName: 'external_directory', toolUseId: 'call-read',
  input: {}, allowAlwaysAllow: true, supportsAlwaysPersist: true,
  permissionDetails: {
    action: 'external_directory',
    resources: ['/Users/me/Developer/reference-project/*', '/private/var/folders/04/super-one-attachments/*'],
    save: ['/Users/me/Developer/reference-project/*'],
    source: { toolName: 'read', toolUseId: 'call-read', messageId: 'msg-reference', input: { path: '/Users/me/Developer/reference-project/docs/spec.md', offset: 1, limit: 200 } },
    metadata: { reason: 'Compare the reference implementation before updating the integration' },
  },
}

/** Permission action, full scope and called-tool args are separate, even with empty metadata. */
export const OpenCodeExternalDirectory: Story = {
  render: () => <><SeedPermission request={OPEN_CODE_EXTERNAL} sessionProvider="opencode" /><PermissionPrompt request={OPEN_CODE_EXTERNAL} /></>,
}

export const OpenCodePermissionNarrow: Story = {
  render: () => <StoryShell width={320}><SeedPermission request={OPEN_CODE_EXTERNAL} sessionProvider="opencode" /><PermissionPrompt request={OPEN_CODE_EXTERNAL} /></StoryShell>,
}

const OPEN_CODE_RESTORED: PermissionRequest = {
  ...OPEN_CODE_EXTERNAL, requestId: 'p-opencode-restored', allowAlwaysAllow: false,
  permissionDetails: { action: 'external_directory', resources: ['/outside/reference/*'], source: { toolUseId: 'call-before-reconnect', messageId: 'msg-before-reconnect' } },
}

export const OpenCodeRestoredPermission: Story = {
  render: () => <><SeedPermission request={OPEN_CODE_RESTORED} sessionProvider="opencode" /><PermissionPrompt request={OPEN_CODE_RESTORED} /></>,
}

const OPEN_CODE_SHELL: PermissionRequest = {
  requestId: 'p-opencode-shell', toolName: 'shell', input: {}, allowAlwaysAllow: true,
  message: 'Inspect the status of the reference repository',
  permissionDetails: { action: 'shell', resources: ['git -C /Users/me/Developer/reference-project status --short', 'git -C /Users/me/Developer/reference-project diff --stat'], save: ['git *'],
    source: { toolName: 'shell', toolUseId: 'call-shell', input: { command: 'git status --short && git diff --stat', workdir: '/Users/me/Developer/reference-project', description: 'Inspect the reference repository' } },
    metadata: { scanner: { commands: 2 } } },
}

export const OpenCodeShellPermission: Story = {
  render: () => <><SeedPermission request={OPEN_CODE_SHELL} sessionProvider="opencode" /><PermissionPrompt request={OPEN_CODE_SHELL} /></>,
}

const OPEN_CODE_EDIT: PermissionRequest = {
  requestId: 'p-opencode-edit', toolName: 'edit', input: {}, allowAlwaysAllow: true,
  permissionDetails: { action: 'edit', resources: ['/Users/me/Developer/reference-project/src/config.ts'], save: ['/Users/me/Developer/reference-project/src/*'],
    metadata: { diff: '@@ -1,2 +1,2 @@\n-export const enabled = false\n+export const enabled = true\n export const version = 2' },
    source: { toolName: 'edit', toolUseId: 'call-edit', input: { path: '/Users/me/Developer/reference-project/src/config.ts', oldString: 'enabled = false', newString: 'enabled = true' } } },
}

export const OpenCodeEditPermission: Story = {
  render: () => <><SeedPermission request={OPEN_CODE_EDIT} sessionProvider="opencode" /><PermissionPrompt request={OPEN_CODE_EDIT} /></>,
}

const OPEN_CODE_WILDCARD: PermissionRequest = {
  ...OPEN_CODE_EXTERNAL, requestId: 'p-opencode-all', permissionDetails: { action: 'external_directory', resources: ['/outside/reference/*'], save: ['*'] },
}

/** Choose Remember: the preview explicitly warns that `*` exceeds the current directory. */
export const OpenCodeBroadSavedScope: Story = {
  render: () => <><SeedPermission request={OPEN_CODE_WILDCARD} sessionProvider="opencode" /><PermissionPrompt request={OPEN_CODE_WILDCARD} /></>,
}

export const BashCommand: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-bash',
        toolName: 'Bash',
        toolUseId: 'tu-bash',
        input: { command: 'rm -rf node_modules && bun install' },
        allowAlwaysAllow: false,
        riskLevel: 'medium',
        message: 'Run shell command',
      }} />
      <Story />
    </>
  )],
}

export const EditWithDiff: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-edit',
        toolName: 'Edit',
        toolUseId: 'tu-edit',
        input: {
          file_path: '/Users/me/projects/super-one/src/main/session/session.ts',
          old_string: 'send(text: string)',
          new_string: 'send(text: string, origin: Origin)',
        },
        allowAlwaysAllow: false,
        toolDiff: EDIT_DIFF,
        toolLineDelta: { added: 4, removed: 1 },
        riskLevel: 'low',
      }} />
      <Story />
    </>
  )],
}

export const WriteFile: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-write',
        toolName: 'Write',
        toolUseId: 'tu-write',
        input: {
          file_path: '/Users/me/projects/super-one/src/shared/new-feature.ts',
          content: 'export const FOO = "bar"\n',
        },
        allowAlwaysAllow: false,
        toolLineDelta: { added: 1, removed: 0 },
        riskLevel: 'low',
      }} />
      <Story />
    </>
  )],
}

export const McpTool: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-mcp',
        toolName: 'mcp__sentry__create_issue',
        toolUseId: 'tu-mcp',
        input: { title: 'Reproducer for chat regression', project: 'super-one' },
        allowAlwaysAllow: false,
        serverName: 'sentry',
        riskLevel: 'medium',
      }} />
      <Story />
    </>
  )],
}

/** Host confirm for an agent terminal command: Allow / Deny, plus the "for this session" / "always in this project" rule rows. */
export const TerminalCommand: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-terminal',
        toolName: 'mcp__superone__terminal_tabs',
        toolUseId: 'tu-terminal',
        input: {
          action: 'run',
          command: 'bun run storybook --ci',
          cwd: '/Users/me/Developer/super-one/apps/desktop',
          rule: 'bun run storybook( .*)?',
          description: 'Start Storybook to check the new terminal stories',
        },
        allowAlwaysAllow: true,
        supportsAlwaysPersist: true,
        requestKind: 'terminal_command_confirm',
        serverName: 'superone',
        message: 'Run `bun run storybook --ci` in a terminal tab?',
      }} />
      <Story />
    </>
  )],
}

/** A command with a leading env assignment; the derived rule generalizes the assignment. */
export const TerminalCommandWithEnv: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-terminal-env',
        toolName: 'mcp__superone__terminal_tabs',
        toolUseId: 'tu-terminal-env',
        input: {
          action: 'run',
          command: 'REMOTE_DEBUGGING_PORT=9361 bun run dev',
          cwd: '/Users/me/Developer/super-one',
          rule: '(\\w+=\\S+ )*bun run dev( .*)?',
          description: 'Start the desktop app with remote debugging so I can drive the renderer',
        },
        allowAlwaysAllow: true,
        supportsAlwaysPersist: true,
        defaultToNo: true,
        decisionReason: 'Auto mode could not verify this command is safe to run without asking.',
        requestKind: 'terminal_command_confirm',
        serverName: 'superone',
        message: 'Run `REMOTE_DEBUGGING_PORT=9361 bun run dev` in a terminal tab?',
      }} />
      <Story />
    </>
  )],
}

/** A command the session routes to another mesh member: the title names that member, and the rules kept are its own. */
export const TerminalCommandOnMember: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-terminal-member',
        toolName: 'mcp__superone__terminal_tabs',
        toolUseId: 'tu-terminal-member',
        input: {
          action: 'run',
          command: 'bun run ios',
          cwd: '/Users/me/Developer/super-one/apps/mobile',
          rule: 'bun run ios( .*)?',
          host: 'Studio MacBook Pro',
        },
        allowAlwaysAllow: true,
        supportsAlwaysPersist: true,
        requestKind: 'terminal_command_confirm',
        serverName: 'superone',
        message: 'On Studio MacBook Pro: Run `bun run ios` in a terminal tab (/Users/me/Developer/super-one/apps/mobile)?',
      }} />
      <Story />
    </>
  )],
}

/** Closing a user tab: same kind, but no always-allow, so no toggle row. */
export const TerminalCloseUserTab: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-terminal-close',
        toolName: 'mcp__superone__terminal_tabs',
        toolUseId: 'tu-terminal-close',
        input: { action: 'close', command: 'node', cwd: '/Users/me/Developer/super-one', tab: 'dev server' },
        allowAlwaysAllow: false,
        requestKind: 'terminal_command_confirm',
        serverName: 'superone',
        message: 'Close the terminal tab “dev server”? This kills whatever is running in it.',
      }} />
      <Story />
    </>
  )],
}

export const SandboxNetworkAccess: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-sandbox',
        toolName: 'SandboxNetworkAccess',
        toolUseId: 'tu-sandbox',
        input: { host: 'api.openai.com' },
        allowAlwaysAllow: false,
        riskLevel: 'high',
        message: 'Outbound network from sandbox',
      }} />
      <Story />
    </>
  )],
}

export const WithSuggestions: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-sugg',
        toolName: 'Bash',
        toolUseId: 'tu-sugg',
        input: { command: 'gh pr create --title "..."' },
        allowAlwaysAllow: false,
        suggestions: [
          { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'gh pr:*' }], destination: 'session' },
          { type: 'setMode', mode: 'acceptEdits' },
          { type: 'setMode', mode: 'auto' },
        ],
        riskLevel: 'low',
      }} />
      <Story />
    </>
  )],
}

/**
 * SDK `defaultToNo` hint (0.3.268+): Deny takes initial focus and the ⏎ hint
 * moves off Allow — approving needs a deliberate click or arrow + Enter.
 */
export const DefaultToNo: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-default-no',
        toolName: 'Bash',
        toolUseId: 'tu-default-no',
        input: { command: 'git push --force origin main' },
        allowAlwaysAllow: false,
        defaultToNo: true,
        riskLevel: 'high',
        message: 'Run shell command',
      }} />
      <Story />
    </>
  )],
}

export const WithBlockedPath: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={{
        requestId: 'p-blocked',
        toolName: 'Read',
        toolUseId: 'tu-blocked',
        input: { file_path: '/Users/me/secrets/.env' },
        allowAlwaysAllow: false,
        blockedPath: '/Users/me/secrets',
        decisionReason: 'Path is outside the project working tree.',
        riskLevel: 'high',
      }} />
      <Story />
    </>
  )],
}

export const NoPending: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission request={null} />
      <Story />
    </>
  )],
}

/** Codex four-button row: Allow / Allow for this session / Decline / Cancel. */
export const CodexAlwaysAllow: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission
        sessionProvider="codex"
        request={{
          requestId: 'p-codex-always',
          toolName: 'Bash',
          toolUseId: 'tu-codex-always',
          input: { command: 'git push --force-with-lease origin feat/grok' },
          allowAlwaysAllow: true,
          riskLevel: 'medium',
          message: 'Run shell command',
        }}
      />
      <Story />
    </>
  )],
}

/** ACP four-button row when Grok offers `allow_always` / `allow-always-mcp`. */
export const AcpAlwaysAllow: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission
        sessionProvider="acp-grok"
        request={{
          requestId: 'p-acp-always',
          toolName: 'Bash',
          toolUseId: 'tu-acp-always',
          input: { command: 'bunx vitest run src/main/acp/acp-permission-map.test.ts' },
          allowAlwaysAllow: true,
          riskLevel: 'medium',
          message: 'Run tests',
        }}
      />
      <Story />
    </>
  )],
}

/** ACP stays on Allow / Deny when the agent does not offer a session grant. */
export const AcpAllowOnce: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission
        sessionProvider="acp-grok"
        request={{
          requestId: 'p-acp-once',
          toolName: 'Edit',
          toolUseId: 'tu-acp-once',
          input: {
            file_path: '/Users/me/projects/super-one/src/main/acp/acp-runtime.ts',
            old_string: 'prompt(blocks)',
            new_string: 'prompt(blocks, { meta: { mode } })',
          },
          allowAlwaysAllow: false,
          toolDiff: EDIT_DIFF,
          riskLevel: 'low',
        }}
      />
      <Story />
    </>
  )],
}

/** MCP URL mode (Claude): opening the link is the consent, so the card answers and closes. */
export const UrlElicitationAcceptOnOpen: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission
        sessionProvider="claude"
        request={{
          requestId: 'p-url-consent',
          toolName: 'github',
          toolUseId: 'p-url-consent',
          input: {},
          allowAlwaysAllow: false,
          requestKind: 'mcp_elicitation',
          serverName: 'github',
          message: 'Sign in to GitHub',
          subtitle: 'https://github.com/login/device?code=WDJB-MJHT&return_to=%2Fsettings%2Fconnections%2Fapplications',
          elicitationUrl: 'https://github.com/login/device?code=WDJB-MJHT&return_to=%2Fsettings%2Fconnections%2Fapplications',
          elicitationAcceptOnOpen: true,
        }}
      />
      <Story />
    </>
  )],
}

/** A form elicitation headed by the server's own permission display copy and label. */
export const ElicitationServerDisplayCopy: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission
        sessionProvider="claude"
        request={{
          ...formElicitation('p-display-copy', 'Deploy to production?', {
            type: 'object',
            required: ['confirm'],
            properties: { confirm: { type: 'boolean', title: 'I have checked the release notes' } },
          }),
          serverName: 'mcp-deploy',
          serverLabel: 'Deploy',
          subtitle: 'Pushes build 42 to the production cluster',
        }}
      />
      <Story />
    </>
  )],
}

/** ACP elicitation keeps the URL / form layout; Always is not a session grant here. */
export const AcpElicitation: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission
        sessionProvider="acp-grok"
        request={{
          requestId: 'p-acp-elicit',
          toolName: 'github',
          toolUseId: 'tu-acp-elicit',
          input: {},
          allowAlwaysAllow: true,
          requestKind: 'mcp_elicitation',
          serverName: 'github',
          message: 'Sign in to GitHub',
          elicitationUrl: 'https://github.com/login/oauth',
          elicitationId: 'e-1',
        }}
      />
      <Story />
    </>
  )],
}

function formElicitation(requestId: string, message: string, requestedSchema: unknown): PermissionRequest {
  return {
    requestId,
    toolName: 'bits-and-bolts',
    toolUseId: requestId,
    input: {},
    allowAlwaysAllow: false,
    requestKind: 'mcp_elicitation',
    serverName: 'bits-and-bolts',
    message,
    ...elicitationFormRequest(requestedSchema),
  }
}

/** Codex `openaiForm`: `cad.reviewForm` in the elicitation card. */
export const McpFormElicitation: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission
        sessionProvider="codex"
        request={formElicitation('p-form', 'Review a CAD reference', {
          type: 'object',
          required: ['reference', 'priority', 'approved', 'tolerance'],
          properties: {
            reference: { type: 'string', title: 'CAD or file URI', format: 'uri', pattern: '^(cad|file):' },
            priority: { type: 'string', title: 'Priority', enum: ['low', 'normal', 'high'] },
            approved: { type: 'boolean', title: 'Approved' },
            tolerance: { type: 'number', title: 'Tolerance (mm)', minimum: 0, maximum: 10 },
          },
        })}
      />
      <Story />
    </>
  )],
}

const swatch = (color: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="${color}"/></svg>`)}`
const BITS_ICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2"><path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 22V12M21 7l-9 5-9-5"/></svg>')}`

/** The server's own icon for the card header, as the MCP probe caches it; cleared on unmount. */
function SeedMcpIcon({ server, src }: { server: string; src: string }) {
  useEffect(() => {
    const previous = useSettingsStore.getState().mcpMeta
    useSettingsStore.setState({ mcpMeta: { ...previous, [server]: { name: server, icons: [{ src }] } } })
    return () => useSettingsStore.setState({ mcpMeta: previous })
  }, [server, src])
  return null
}

/** `cad.pickFile` with its server icon in the header; image options are list rows. */
export const McpFormWithServerIcon: Story = {
  decorators: [(Story) => (
    <>
      <SeedMcpIcon server="bits-and-bolts" src={BITS_ICON} />
      <SeedPermission
        sessionProvider="codex"
        request={formElicitation('p-form-icon', 'Choose a CAD part', {
          type: 'object',
          required: ['part'],
          properties: {
            part: { type: 'string', title: 'CAD part', oneOf: [
              { const: 'hex', title: 'M6 hex bolt', description: 'Fastener for the main joint.', 'x-openai-thumbnail': { src: swatch('#0ea5e9') } },
              { const: 'washer', title: 'M6 washer', 'x-openai-thumbnail': { src: swatch('#f97316') } },
              { const: 'spacer', title: 'Nylon spacer' },
            ] },
          },
        })}
      />
      <Story />
    </>
  )],
}

/** An implicit resource selection needs user uploads, which SuperOne does not offer yet. */
export const McpUnsupportedForm: Story = {
  decorators: [(Story) => (
    <>
      <SeedPermission
        sessionProvider="codex"
        request={formElicitation('p-form-unsupported', 'Choose CAD references', {
          type: 'object',
          properties: {
            references: {
              type: 'array',
              items: { type: 'string', format: 'uri' },
              'x-openai-input': { type: 'resource', selection: 'implicit', options: [] },
            },
          },
        })}
      />
      <Story />
    </>
  )],
}


const HUMAN_COMMAND: PermissionRequest = {
  requestId: 'p-human-command', toolName: 'Bash', input: { command: 'git push origin release', cwd: '/workspace/project' },
  requiresHumanApproval: true, allowAlwaysAllow: false,
  decisionReason: 'This managed command requires a fresh human decision.',
}

function HumanCheckpointDemo({ request = HUMAN_COMMAND }: { request?: PermissionRequest } = {}) {
  const [pending, setPending] = useState(true)
  const [result, setResult] = useState('Awaiting a fresh human decision')
  useEffect(() => {
    const original = useChatStore.getState().respondToPermission
    useChatStore.setState({ respondToPermission: async (id, allow) => {
      if (id !== request.requestId) return false
      setResult(allow ? 'Allowed once' : 'Declined')
      setPending(false)
      return true
    } })
    return () => { useChatStore.setState({ respondToPermission: original }) }
  }, [request])
  return <>
    <SeedPermission request={pending ? request : null} sessionProvider="codex" />
    <div className="mb-3 flex flex-wrap gap-2 text-xs">
      <button onClick={() => { setPending(false); setResult('Resolved by the server; late clicks are ignored') }}>Resolve on server</button>
      <button onClick={() => { setPending(true); setResult('Unanswered checkpoint replayed after reconnect') }}>Reconnect / replay</button>
    </div>
    {pending && <PermissionPrompt request={request} />}
    <p className="mt-3 text-xs text-muted-foreground">{result}</p>
  </>
}

/** Uses production decisions, with local responses and explicit server resolution/replay controls. */
export const CodexHumanCheckpoint: Story = { render: () => <HumanCheckpointDemo /> }
export const CodexHumanCheckpointNarrow: Story = { render: () => <StoryShell width={320}><HumanCheckpointDemo /></StoryShell> }

const EXTRA_GRANTS: PermissionRequest = {
  ...HUMAN_COMMAND, requestId: 'p-additional-grants',
  permissionDetails: { action: 'shell', resources: [], source: { toolName: 'Bash', input: HUMAN_COMMAND.input },
    metadata: { additionalPermissions: { fileSystem: { read: ['/outside/参考材料'], write: ['/outside/release-artifacts'] }, network: { enabled: true } } } },
}
export const CodexAdditionalGrants: Story = { render: () => <HumanCheckpointDemo request={EXTRA_GRANTS} /> }
export const CodexAdditionalGrantsNarrow: Story = { render: () => <StoryShell width={320}><HumanCheckpointDemo request={EXTRA_GRANTS} /></StoryShell> }
