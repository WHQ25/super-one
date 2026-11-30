import { describe, expect, it } from 'vitest'
import { resolveDesktopTerminalCwd } from './resolve-terminal-cwd'

describe('resolveDesktopTerminalCwd', () => {
  it('opens Bot non-work sessions and explicit tilde requests in homeDir', () => {
    expect(resolveDesktopTerminalCwd({
      projectPath: '/bots/b1',
      sessionId: 'home-1',
      getSession: () => ({ cwd: '/bots/b1' }),
      getBotOwner: () => ({ role: 'home' }),
      homeDir: () => '/Users/tester',
    })).toBe('/Users/tester')

    expect(resolveDesktopTerminalCwd({
      projectPath: '/remote/bots/b1',
      cwd: '~',
      getSession: () => undefined,
      getBotOwner: () => null,
      homeDir: () => '/Users/tester',
    })).toBe('/Users/tester')
  })

  it('keeps checkout cwd for bot work sessions and plain project sessions', () => {
    expect(resolveDesktopTerminalCwd({
      projectPath: '/repo',
      sessionId: 'work-1',
      getSession: () => ({ cwd: '/bots/b1/projects/repo/wt' }),
      getBotOwner: () => ({ role: 'work' }),
      homeDir: () => '/Users/tester',
    })).toBe('/bots/b1/projects/repo/wt')

    expect(resolveDesktopTerminalCwd({
      projectPath: '/repo',
      sessionId: 'plain-1',
      getSession: () => ({ cwd: '/repo/sub' }),
      getBotOwner: () => null,
      homeDir: () => '/Users/tester',
    })).toBe('/repo/sub')

    expect(resolveDesktopTerminalCwd({
      projectPath: '/repo',
      getSession: () => undefined,
      getBotOwner: () => null,
      homeDir: () => '/Users/tester',
    })).toBe('/repo')
  })
})
