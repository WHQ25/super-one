import { describe, expect, it } from 'vitest'
import { isBotDmSession, isOpenBotRow, keepViewingBot, replacementForLeftBot, viewingBotArrived, type BotHomeLanding, type ViewingBotNav } from './use-active-bot'
import { botFixture } from '../sidebar/bot-fixtures'

const viewing: ViewingBotNav = { id: 'bot-b', homePath: '/bots/b', homeSessionId: null }
const landing: BotHomeLanding = { botId: 'bot-b', projectPath: 'remote:conn:/bots/b', sessionId: 'home-b' }

describe('keepViewingBot', () => {
  it('stays while the previous session is still the one on screen', () => {
    expect(keepViewingBot({
      folderChanged: false,
      sessionChanged: false,
      currentFolder: '/work',
      currentSessionId: 'prev',
      viewing,
      landing: null,
    })).toBe(true)
  })

  it('leaves when the user opens another session', () => {
    expect(keepViewingBot({
      folderChanged: true,
      sessionChanged: true,
      currentFolder: '/work',
      currentSessionId: 'other',
      viewing,
      landing: null,
    })).toBe(false)
    expect(keepViewingBot({
      folderChanged: false,
      sessionChanged: true,
      currentFolder: '/work',
      currentSessionId: 'other',
      viewing,
      landing: null,
    })).toBe(false)
  })

  it('stays when the active session id disappears without a folder change', () => {
    expect(keepViewingBot({
      folderChanged: false,
      sessionChanged: true,
      currentFolder: '/work',
      currentSessionId: null,
      viewing,
      landing: null,
    })).toBe(true)
  })

  it('stays when the Home Thread this open asked for is what landed', () => {
    expect(keepViewingBot({
      folderChanged: true,
      sessionChanged: true,
      currentFolder: landing.projectPath,
      currentSessionId: 'prev',
      viewing,
      landing,
    })).toBe(true)
    expect(viewingBotArrived({
      currentSessionId: landing.sessionId,
      viewing,
      landing,
    })).toBe(true)
  })
})

describe('replacementForLeftBot', () => {
  const parked = { id: 'healthy', homePath: '/bots/healthy', homeSessionId: 'home-healthy', isMain: false }
  const main = { id: 'main', homePath: '/bots/main', homeSessionId: 'home-main', isMain: true }
  const left = { id: 'gone', homePath: '/bots/gone', homeSessionId: null, isMain: false }

  it('returns the bot whose session is still on screen', () => {
    expect(replacementForLeftBot([main, parked, left], 'gone', {
      folder: '/bots/healthy',
      sessionId: 'home-healthy',
    })?.id).toBe('healthy')
  })

  it('returns the main bot when the parked session is not a remaining bot', () => {
    expect(replacementForLeftBot([main, left], 'gone', {
      folder: '/bots/gone',
      sessionId: null,
    })?.id).toBe('main')
  })
})

describe('isOpenBotRow', () => {
  const broken = { id: 'broken', homePath: '/bots/broken', homeSessionId: null }
  const healthy = { id: 'healthy', homePath: '/bots/healthy', homeSessionId: 'home-healthy' }
  const parked = { folder: '/bots/healthy', sessionId: 'home-healthy', roomId: null, viewingBotId: 'broken' as string | null }

  it('selects only the bot whose thread has not started while its session is still parked behind', () => {
    expect(isOpenBotRow(broken, parked)).toBe(true)
    expect(isOpenBotRow(healthy, parked)).toBe(false)
  })

  it('selects the bot that owns the session once no other bot is held open', () => {
    const view = { ...parked, viewingBotId: null }
    expect(isOpenBotRow(healthy, view)).toBe(true)
    expect(isOpenBotRow(broken, view)).toBe(false)
  })
})

describe('isBotDmSession', () => {
  it('recognizes additional active homeSessions unless rendered as plainSession', () => {
    const bot = botFixture({
      homeSessionId: 'home-1',
      homeSessions: [{ sessionId: 'home-1', title: 'Main' }, { sessionId: 'home-2', title: 'Second' }],
      workSessions: [{ sessionId: 'work-1', title: 'Work' }],
    })
    expect(isBotDmSession(bot, 'home-2')).toBe(true)
    expect(isBotDmSession(bot, 'home-2', { plainSession: true })).toBe(false)
    expect(isBotDmSession(bot, 'work-1')).toBe(false)
  })
})
