import { describe, expect, it } from 'vitest'
import { defaultShell } from './default-shell'

describe('defaultShell', () => {
  it('prefers pwsh.exe from PATH on Windows even when COMSPEC is cmd.exe', () => {
    const pwshPath = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
    const result = defaultShell({
      platform: 'win32',
      env: {
        COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
        Path: 'C:\\Windows\\System32;"C:\\Program Files\\PowerShell\\7"',
      },
      isFile: (p) => p === pwshPath,
    })
    expect(result).toBe(pwshPath)
  })

  it('checks standard PowerShell 7 install path when pwsh.exe is not in PATH', () => {
    const standardPwsh = 'D:\\Programs\\PowerShell\\7\\pwsh.exe'
    const result = defaultShell({
      platform: 'win32',
      env: {
        COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
        ProgramFiles: 'D:\\Programs',
        PATH: 'C:\\Windows\\System32',
      },
      isFile: (p) => p === standardPwsh,
    })
    expect(result).toBe(standardPwsh)
  })

  it('falls back to powershell.exe on Windows when pwsh.exe is unavailable', () => {
    const result = defaultShell({
      platform: 'win32',
      env: {
        COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
        PATH: 'C:\\Windows\\System32',
      },
      isFile: () => false,
    })
    expect(result).toBe('powershell.exe')
  })

  it('uses SHELL or /bin/bash on non-Windows platforms', () => {
    expect(defaultShell({ platform: 'darwin', env: { SHELL: '/bin/zsh' } })).toBe('/bin/zsh')
    expect(defaultShell({ platform: 'linux', env: {} })).toBe('/bin/bash')
  })
})
