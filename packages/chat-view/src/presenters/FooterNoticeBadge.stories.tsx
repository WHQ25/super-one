import type { Meta, StoryObj } from '@storybook/react-vite'
import { Clock } from 'lucide-react'
import { useState } from 'react'
import { within } from 'storybook/test'
import { FooterNoticeBadge, OrphanFooterNoticeRow, type FooterNoticeItem } from './FooterNoticeBadge'

const storageWarningItem: FooterNoticeItem = {
  id: 'storage-warning',
  tone: 'warning',
  label: 'Storage Warning',
  title: 'Claude Code · Storage Warning',
  body: 'Could not save session transcripts and Claude Code configuration because the disk quota is exhausted. Resuming affected sessions may omit part of the conversation.',
  detailsRows: [
    { label: 'code', value: 'EDQUOT' },
    { label: 'lost', value: 'transcript, global_config' },
    { label: 'transcriptSessionIds', value: 'previous-session, current-session' },
  ],
  clipboardText: 'Claude Code · Storage Warning\ncode: EDQUOT\nlost: transcript, global_config',
  dataAttr: { 'data-system-notice': 'warning' },
}

const infoLevels: FooterNoticeItem[] = [
  {
    id: 'info',
    tone: 'info',
    label: 'Claude Code Notice',
    title: 'Claude Code Notice',
    body: 'info: <b>provider text</b> is shown literally.',
    clipboardText: 'Claude Code Notice\ninfo: <b>provider text</b> is shown literally.',
  },
  {
    id: 'suggestion',
    tone: 'suggestion',
    label: 'Claude Code Suggestion',
    title: 'Claude Code Suggestion',
    body: 'Consider adding a CLAUDE.md note for repeated steps.',
    clipboardText: 'Claude Code Suggestion',
  },
  {
    id: 'warning',
    tone: 'warning',
    label: 'Claude Code Warning',
    title: 'Claude Code Warning',
    body: 'A hook callback failed. The requested action was blocked.',
    detailsRows: [{ label: 'tool_use_id', value: 'toolu_01abc' }],
    clipboardText: 'Claude Code Warning\ntool_use_id: toolu_01abc',
  },
]

const pluginErrorItem: FooterNoticeItem = {
  id: 'plugin-err',
  tone: 'error',
  label: 'Plugin Error',
  title: 'token-weather@acme-internal',
  body: 'hooks/hooks.json: modules[0] ./register.js was not found',
  detailsRows: [{ label: 'plugin', value: 'token-weather@acme-internal' }],
  clipboardText: 'token-weather@acme-internal: hooks/hooks.json: modules[0] ./register.js was not found',
}

const inlineTurnErrorItems: FooterNoticeItem[] = [
  {
    id: 'strict-review',
    tone: 'error',
    label: 'Error',
    title: 'Error',
    body: 'Codex requires strict safety review for this turn.',
    clipboardText: 'Codex requires strict safety review for this turn.',
  },
  {
    id: 'inbox-delivery',
    tone: 'error',
    label: 'Error',
    title: 'Error',
    body: 'Pending input delivery could not be confirmed. Stop the turn to cancel execution; the input was not resent.',
    clipboardText: 'Pending input delivery could not be confirmed.',
  },
]

const mcpStartupFailedItem: FooterNoticeItem = {
  id: 'mcp-failed',
  tone: 'warning',
  label: 'MCP Startup Failed',
  title: 'MCP Startup Failed',
  body: 'MCP server local-db failed to start',
  detailsRows: [{ label: 'local-db', value: 'failed' }],
  clipboardText: 'MCP server local-db failed to start',
}

const localFallbackItem: FooterNoticeItem = {
  id: 'fallback-local',
  tone: 'warning',
  label: 'Fallback · Opus 5',
  title: 'This response came from Opus 5',
  body: 'Only this response used a fallback model (primary model declined). Your session model is unchanged.',
  detailsRows: [
    { label: 'from', value: 'claude-fable-5' },
    { label: 'to', value: 'claude-opus-5' },
    { label: 'trigger', value: 'refusal' },
    { label: 'scope', value: 'local' },
  ],
  clipboardText: 'This response came from Opus 5\ntrigger: refusal',
  dataAttr: {
    'data-model-fallback': 'refusal',
    'data-model-fallback-outcome': 'swapped',
    'data-model-fallback-scope': 'local',
  },
}

const declinedFallbackItem: FooterNoticeItem = {
  id: 'fallback-declined',
  tone: 'warning',
  label: 'Fable 5 declined',
  title: 'Fable 5 declined',
  body: 'No fallback model was available.',
  detailsRows: [
    { label: 'model', value: 'claude-fable-5' },
    { label: 'trigger', value: 'refusal' },
    { label: 'category', value: 'cyber' },
  ],
  clipboardText: 'Fable 5 declined\nNo fallback model was available.',
  dataAttr: {
    'data-model-fallback': 'refusal',
    'data-model-fallback-outcome': 'declined',
  },
}

function McpSignInPreview({ initialBusy = false }: { initialBusy?: boolean }) {
  const [busy, setBusy] = useState(initialBusy)
  const item: FooterNoticeItem = {
    id: 'mcp-reauth',
    tone: 'warning',
    label: 'MCP Sign-in Required',
    title: 'MCP Sign-in Required',
    body: 'MCP server linear needs re-authentication',
    detailsRows: [{ label: 'linear', value: 'reauthenticationRequired' }],
    action: {
      label: busy ? 'Waiting for authorization…' : 'Sign in to linear',
      busy,
      onClick: () => setBusy(true),
    },
    clipboardText: 'MCP server linear needs re-authentication',
  }
  return <FooterNoticeBadge item={item} onCopy={() => true} />
}

function CompactionPreview({ withDismiss = true }: { withDismiss?: boolean }) {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return <span className="text-xs text-muted-foreground">Dismissed</span>
  const item: FooterNoticeItem = {
    id: 'compact-err',
    tone: 'error',
    label: 'Compaction failed',
    title: 'Compaction failed',
    body: 'request error: error sending request for url (https://api.example.com/v1/responses)',
    clipboardText: 'Compaction failed\nrequest error',
    ...(withDismiss ? { onDismiss: () => setDismissed(true) } : {}),
  }
  return <FooterNoticeBadge item={item} onCopy={() => true} />
}

const meta = {
  title: 'Chat/FooterNoticeBadge',
  component: FooterNoticeBadge,
  parameters: { layout: 'padded' },
  args: {
    item: storageWarningItem,
    onCopy: () => true,
  },
} satisfies Meta<typeof FooterNoticeBadge>

export default meta
type Story = StoryObj<typeof meta>

export const StorageWarning: Story = {}

export const StorageWarningExpanded: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Storage Warning' }))
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog')
    const details = within(dialog).queryByRole('button', { expanded: false })
    if (details) await userEvent.click(details)
  },
}

export const StorageWarningNarrow: Story = {
  decorators: [(Story) => <div className="w-70 bg-background p-3 text-foreground"><Story /></div>],
  play: StorageWarningExpanded.play,
}

export const InformationalLevels: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      {infoLevels.map((item) => (
        <FooterNoticeBadge key={item.id} item={item} onCopy={() => true} />
      ))}
    </div>
  ),
}

export const PluginLoadError: Story = {
  args: { item: pluginErrorItem },
}

export const NonTerminalInlineErrors: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      {inlineTurnErrorItems.map((item) => (
        <FooterNoticeBadge key={item.id} item={item} onCopy={() => true} />
      ))}
    </div>
  ),
}

export const CompactionFailure: Story = {
  render: () => (
    <div className="flex flex-col gap-3 text-xs text-muted-foreground">
      <div className="flex items-center gap-2">
        <span>With dismiss:</span>
        <CompactionPreview withDismiss />
      </div>
      <div className="flex items-center gap-2">
        <span>Read-only:</span>
        <CompactionPreview withDismiss={false} />
      </div>
    </div>
  ),
}

export const McpStartupStates: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      <FooterNoticeBadge item={mcpStartupFailedItem} onCopy={() => true} />
      <McpSignInPreview />
      <McpSignInPreview initialBusy />
    </div>
  ),
}

export const CombinedFooterWideAndNarrow: Story = {
  render: () => (
    <div className="space-y-6 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-1.5">
        <Clock className="size-3" />
        <span>42s</span>
        <span>·</span>
        <span>↑ 540 ↓ 738</span>
        <span>·</span>
        <FooterNoticeBadge item={pluginErrorItem} onCopy={() => true} />
        <span>·</span>
        <FooterNoticeBadge item={storageWarningItem} onCopy={() => true} />
      </div>
      <div className="w-70 border p-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Clock className="size-3" />
          <span>42s</span>
          <span>·</span>
          <span>↑ 540 ↓ 738</span>
          <span>·</span>
          <FooterNoticeBadge item={pluginErrorItem} onCopy={() => true} />
          <span>·</span>
          <FooterNoticeBadge item={storageWarningItem} onCopy={() => true} />
        </div>
      </div>
      <OrphanFooterNoticeRow items={[pluginErrorItem, storageWarningItem]} onCopy={() => true} />
    </div>
  ),
}

export const ModelFallbackFooterBadges: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <Clock className="size-3" />
      <span>12s</span>
      <span>·</span>
      <span>↑ 540 ↓ 738</span>
      <span>·</span>
      <FooterNoticeBadge item={localFallbackItem} onCopy={() => true} />
      <span>·</span>
      <FooterNoticeBadge item={declinedFallbackItem} onCopy={() => true} />
    </div>
  ),
}
