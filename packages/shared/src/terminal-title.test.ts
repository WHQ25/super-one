import { describe, expect, it } from 'vitest'
import { formatTerminalTitle, isPowerShellTitle } from './terminal-title'

describe('formatTerminalTitle', () => {
  it('shortens Windows PowerShell executable paths', () => {
    expect(formatTerminalTitle('C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')).toBe('powershell')
    expect(formatTerminalTitle('C:\\Program Files\\PowerShell\\7\\pwsh.exe')).toBe('pwsh')
  })

  it('shortens Windows cmd executable paths while preserving command suffix', () => {
    expect(formatTerminalTitle('C:\\WINDOWS\\system32\\cmd.exe')).toBe('cmd')
    expect(formatTerminalTitle('C:\\WINDOWS\\system32\\cmd.exe - npm run dev')).toBe('cmd - npm run dev')
  })

  it('leaves POSIX and custom titles unchanged', () => {
    expect(formatTerminalTitle('~/Developer/super-one')).toBe('~/Developer/super-one')
    expect(formatTerminalTitle('zsh')).toBe('zsh')
    expect(formatTerminalTitle('   ')).toBe('')
  })
})

describe('isPowerShellTitle', () => {
  it('matches PowerShell titles', () => {
    expect(isPowerShellTitle('powershell')).toBe(true)
    expect(isPowerShellTitle('pwsh')).toBe(true)
    expect(isPowerShellTitle('Windows PowerShell')).toBe(true)
    expect(isPowerShellTitle('pwsh - npm run dev')).toBe(true)
  })

  it('does not match other shells or generic titles', () => {
    expect(isPowerShellTitle('zsh')).toBe(false)
    expect(isPowerShellTitle('bash')).toBe(false)
    expect(isPowerShellTitle('cmd')).toBe(false)
    expect(isPowerShellTitle('Terminal')).toBe(false)
  })
})
