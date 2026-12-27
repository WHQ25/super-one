import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { BotImportDialog } from './BotImportDialog'

const spec = {
  version: 1 as const,
  name: 'CI Watcher',
  description: 'Watches CI and reports failures.',
  avatar: { emoji: '🛠️' },
  runtime: { harnessId: 'claude' as const, permissionMode: 'auto' as const },
  computer: { kind: 'host' as const },
  projects: [
    { remote: 'git@github.com:acme/app.git', path: '/Users/old-mac/src/app' },
    { remote: 'git@github.com:acme/infra.git', path: '/Users/old-mac/src/infra' },
  ],
}

const meta = {
  title: 'Settings/Bots/BotImportDialog',
  component: BotImportDialog,
  args: { onImport: fn(async () => {}), onCancel: fn() },
} satisfies Meta<typeof BotImportDialog>

export default meta
type Story = StoryObj<typeof meta>

const contents = {
  soul: '# CI Watcher\n\nYou watch the pipelines of the app and infra repositories.\nReport a failure once, with the job, the commit and the first error line.\nNever restart a job on your own.',
  servers: [
    { name: 'github', launches: ['npx -y @modelcontextprotocol/server-github'], env: ['GITHUB_TOKEN'], headers: [] },
    { name: 'linear', launches: ['https://mcp.linear.app/sse'], env: [], headers: ['Authorization'] },
  ],
  skills: [
    { name: 'triage-ci', description: 'Reads a failed run and names the first failing step.' },
    { name: 'weekly-report', description: '' },
  ],
  apps: ['ci-board'],
  memory: 14,
  rest: { count: 0, sample: [] as string[] },
}

/** Files the dialog does not list: left behind unless the box is ticked. */
const rest = { count: 9, sample: ['.claude/settings.json', '.codex/config.toml', 'notes/handover.md', 'notes/people.md', 'scripts/restart.sh'] }

const environments = [{ environmentId: 'env-studio', label: 'Mac Studio', connected: true, harnessIds: ['claude'] }]

export const WithRepositories: Story = { args: { preview: { token: 't', spec } } }
export const NoRepositories: Story = { args: { preview: { token: 't', spec: { ...spec, projects: undefined } } } }
/** Everything an archive installs: the soul, MCP servers and skills to untick, mini-apps. */
export const WithBundledTools: Story = { args: { preview: { token: 't', spec, contents } } }
/** The mode it runs in when the archive names none, on a paired machine. */
export const OnPairedMachine: Story = {
  args: { preview: { token: 't', spec: { ...spec, runtime: { harnessId: 'claude' as const }, computer: { kind: 'remote' as const, environmentId: 'env-studio' }, projects: undefined }, contents, environments } },
}
/** Bound to a machine this desktop has never paired with. */
export const OnUnpairedMachine: Story = {
  args: { preview: { token: 't', spec: { ...spec, computer: { kind: 'remote' as const, environmentId: 'env-9f2c41' }, projects: undefined }, contents: { servers: [], skills: [], apps: [], memory: 0, rest: { count: 0, sample: [] } }, environments } },
}
export const InSandbox: Story = {
  args: { preview: { token: 't', spec: { ...spec, computer: { kind: 'sandbox' as const, environmentId: 'superone-bot-1a2b3c4d5e6f' }, projects: undefined }, contents } },
}
/** Long commands, many entries and a long soul scroll inside the dialog. */
export const LongContents: Story = {
  args: {
    preview: {
      token: 't',
      spec,
      contents: {
        soul: Array.from({ length: 40 }, (_, index) => `Rule ${index + 1}: keep the report short and name the failing job first.`).join('\n'),
        soulCut: true,
        servers: Array.from({ length: 6 }, (_, index) => ({
          name: `server-${index + 1}`,
          launches: [`/Users/old-mac/.local/share/tools/very/long/path/to/an/mcp-server-binary-${index + 1} --config /Users/old-mac/.config/tools/server-${index + 1}.json --verbose`],
          env: ['API_TOKEN', 'API_BASE_URL', 'HTTPS_PROXY'],
          headers: [],
        })),
        skills: Array.from({ length: 8 }, (_, index) => ({ name: `skill-${index + 1}`, description: 'Does one thing for the pipeline and writes a short note about what it found.' })),
        apps: ['ci-board', 'release-calendar'],
        memory: 240,
        rest: { count: 1280, sample: Array.from({ length: 5 }, (_, index) => `.claude/projects/-Users-old-mac-src-app/very/long/path/to/a/session/transcript-${index + 1}.jsonl`) },
      },
    },
  },
}
export const NarrowWithBundledTools: Story = {
  args: { preview: { token: 't', spec, contents } },
  parameters: { viewport: { defaultViewport: 'mobile1' } },
}
/** The archive holds settings, hooks and notes besides what is listed: they stay behind by default. */
export const WithOtherFiles: Story = { args: { preview: { token: 't', spec, contents: { ...contents, rest } } } }
/** A single other file, named in full. */
export const WithOneOtherFile: Story = {
  args: { preview: { token: 't', spec: { ...spec, projects: undefined }, contents: { ...contents, servers: [], skills: [], apps: [], rest: { count: 1, sample: ['.claude/settings.json'] } } } },
}
export const NarrowWithOtherFiles: Story = {
  args: { preview: { token: 't', spec, contents: { ...contents, rest } } },
  parameters: { viewport: { defaultViewport: 'mobile1' } },
}
export const NotABotArchive: Story = { args: { preview: { token: 't', error: 'runtime.harnessId must be one of: claude, codex.' } } }

export const WithProgramDrafts: Story = {
  args: { preview: { token: 't', spec, contents: { ...contents, rest, programs: [
    { path: 'behaviors/pipeline.json', kind: 'manifest', size: 200 },
    { path: 'behaviors/triage/index.ts', kind: 'behavior', size: 200 },
    { path: 'actions/check.ts', kind: 'action', size: 200 },
  ] } } },
}
