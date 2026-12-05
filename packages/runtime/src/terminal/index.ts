/**
 * Agent-facing terminal core shared by every PTY host
 * (docs/features/terminal-agent-tools.md): rendered screen, command-bounded
 * agent control, waits, keys, the command gate and the `terminal_*` handlers.
 */
export * from './agent-terminal'
export * from './command-gate'
export * from './default-shell'
export * from './session-rules'
export * from './terminal-control'
export * from './terminal-keys'
export * from './terminal-screen'
export * from './terminal-wait'
export * from './tools'
