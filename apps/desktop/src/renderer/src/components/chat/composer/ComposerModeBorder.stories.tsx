import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import type { ComposerMode } from '@superone/shared/composer-mode'
import { ComposerModeBorder } from './ComposerModeBorder'
import { GroupedModelEffortSelector } from '../model-selector/GroupedModelEffortSelector'

function Composer({ mode, draft, width = 640, running = false, armed = false }: {
  mode: ComposerMode; draft: string; width?: number; running?: boolean; armed?: boolean
}) {
  const persistent = mode === 'codex-persistent'
  const [effort, setEffort] = useState(persistent ? 'persistent' : 'ultra')
  const [isArmed, setIsArmed] = useState(armed)
  const isCodex = persistent || mode === 'codex-ultra'
  const activeMode: ComposerMode | null = mode === 'ultrathink'
    ? mode
    : running
      ? mode
      : isCodex
        ? (isArmed && (effort === 'ultra' || effort === 'persistent')
            ? (effort === 'persistent' ? 'codex-persistent' : 'codex-ultra')
            : null)
        : (isArmed || draft.includes('ultracode') ? 'ultracode' : null)
  return (
    <div className={`relative z-10 rounded-xl border ${activeMode ? 'border-transparent' : 'border-border'} px-3 py-2`} style={{ width, maxWidth: '100%' }}>
      {activeMode && <ComposerModeBorder mode={activeMode} />}
      <div className="min-h-9 whitespace-pre-wrap text-sm leading-6 text-foreground">
        {draft || <span className="text-muted-foreground">Ask anything…</span>}
      </div>
      <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
        <span className="rounded-md px-1.5 py-1">+</span>
        {isCodex ? (
          <GroupedModelEffortSelector
            models={[{ id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }]}
            selectedModelId="gpt-6.1-sol"
            onSelectModel={() => {}}
            effortOptions={[
              { value: 'high', label: 'High' },
              { value: 'xhigh', label: 'Extra High' },
              { value: 'ultra', label: 'Ultra' },
            ]}
            persistentEffort={persistent ? { value: 'persistent', label: 'Persistent' } : undefined}
            selectedEffort={effort}
            effortLabelClassName={effort === 'ultra' ? 'codex-ultra-text' : effort === 'persistent' ? 'codex-persistent-text' : undefined}
            onSelectEffort={(next) => {
              setEffort(next)
              setIsArmed(next === 'ultra' || next === 'persistent')
            }}
          />
        ) : <span className="rounded-md px-1.5 py-1">Opus 5.5 · Extra High</span>}
      </div>
    </div>
  )
}

const meta = {
  title: 'Chat/Composer/ComposerModeBorder',
  component: Composer,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Composer>

export default meta
type Story = StoryObj<typeof meta>

export const Ultracode: Story = { args: { mode: 'ultracode', draft: '', armed: true } }

export const Ultrathink: Story = { args: { mode: 'ultrathink', draft: 'Find the race in the session store, ultrathink' } }

export const CodexUltra: Story = { args: { mode: 'codex-ultra', draft: '', armed: true } }

export const CodexUltraNarrow: Story = { args: { mode: 'codex-ultra', draft: '', width: 320, armed: true } }

export const CodexPersistentRunning: Story = { args: { mode: 'codex-persistent', draft: '', running: true } }

export const CodexPersistentIdle: Story = { args: { mode: 'codex-persistent', draft: '' } }

/** A taller draft: the ring and its sparkles follow the box. */
export const LongDraft: Story = {
  args: {
    mode: 'ultracode',
    draft: '把 session 存储层迁到 SQLite，并补齐迁移测试。\n顺便检查冷启动时会不会丢数据，\n最后把结论写进 docs/features/sessions.md。ultracode',
  },
}

/** A narrow pane. */
export const Narrow: Story = { args: { mode: 'ultrathink', draft: 'ultrathink', width: 320 } }
