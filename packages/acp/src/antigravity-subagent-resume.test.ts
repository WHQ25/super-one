import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import {
  disposeAntigravitySubagentTracker,
  markAntigravityForegroundTurnEnded,
  noteAntigravitySubagentEvents,
} from './antigravity-subagent'

// Shapes follow a real agy run (2026-12-11): an image subagent finishes, the parent
// wakes it again with send_message, and the child appends a second run to the same
// transcript.jsonl after its first run's terminal PLANNER_RESPONSE.

const PARENT = 'parent-sid'
const SUB = 'sub-sid'
const tempDirs: string[] = []

afterEach(() => {
  disposeAntigravitySubagentTracker()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

const line = (record: Record<string, unknown>) => `${JSON.stringify(record)}\n`

function runRecords(step: number, imagePath: string): string[] {
  return [
    line({ step_index: step, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T04:15:38Z', content: 'The following is a <SYSTEM_MESSAGE>…' }),
    line({ step_index: step + 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T04:15:38Z', tool_calls: [{ id: `img_${step}`, name: 'generate_image', args: {} }] }),
    line({ step_index: step + 2, type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T04:15:47Z', content: `Generated image is saved at ${imagePath}.`, media: [{ mime_type: 'image/jpeg', uri: imagePath }] }),
    line({ step_index: step + 3, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T04:16:10Z', tool_calls: [{ id: `msg_${step}`, name: 'send_message', args: { Message: `"Saved at ${imagePath}"`, Recipient: `"${PARENT}"` } }] }),
    line({ step_index: step + 4, type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T04:16:17Z', content: `Message sent to "${PARENT}".` }),
    line({ step_index: step + 5, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T04:16:17Z', content: `Saved at ${imagePath}` }),
  ]
}

function setup() {
  const brainRoot = mkdtempSync(join(tmpdir(), 'superone-agy-resume-'))
  tempDirs.push(brainRoot)
  const parentLogs = join(brainRoot, PARENT, '.system_generated', 'logs')
  const subLogs = join(brainRoot, SUB, '.system_generated', 'logs')
  mkdirSync(parentLogs, { recursive: true })
  mkdirSync(subLogs, { recursive: true })
  const subTranscript = join(subLogs, 'transcript.jsonl')
  writeFileSync(join(parentLogs, 'transcript_full.jsonl'), line({
    step_index: 3,
    type: 'GENERIC',
    status: 'DONE',
    created_at: new Date().toISOString(),
    content: `Created the following subagent:\n${JSON.stringify({ conversationId: SUB, logAbsoluteUri: `file://${subTranscript}` })}`,
  }))
  const first = join(brainRoot, PARENT, 'desk.jpg')
  const edited = join(brainRoot, PARENT, 'desk_edited.jpg')
  writeFileSync(subTranscript, runRecords(0, first).join(''))
  return { brainRoot, subTranscript, edited }
}

function note(brainRoot: string, messageId: string, events: AgentEvent[], emitted: AgentEvent[]) {
  noteAntigravitySubagentEvents(PARENT, messageId, events, (ev) => emitted.push(ev), [brainRoot])
}

const agentCall: AgentEvent = {
  type: 'content_delta',
  messageId: 'msg-1',
  delta: { type: 'tool_use', toolUseId: 'call_agent', toolName: 'Agent', input: JSON.stringify({ subagent_type: 'image-generator', description: 'Desk', prompt: 'desk' }) },
}

function sendCall(to: string, toolUseId = 'call_send', isError = false): AgentEvent[] {
  return [
    { type: 'content_delta', messageId: 'msg-2', delta: { type: 'tool_use', toolUseId, toolName: 'SendMessage', input: JSON.stringify({ to, message: 'edit it' }) } },
    { type: 'content_delta', messageId: 'msg-2', delta: { type: 'tool_result', toolUseId, summary: isError ? 'Subagent not found.' : `Message sent to "${to}".`, ...(isError ? { isError } : {}) } },
  ]
}

function resultsFor(emitted: AgentEvent[], toolUseId: string) {
  return emitted.flatMap((e) => (e.type === 'content_delta' && e.delta.type === 'tool_result' && e.delta.toolUseId === toolUseId ? [{ messageId: e.messageId, delta: e.delta }] : []))
}

describe('antigravity subagent resumed by SendMessage', () => {
  it('puts only the images of the resumed run on the SendMessage result, without rewriting it', () => {
    const { brainRoot, subTranscript, edited } = setup()
    const emitted: AgentEvent[] = []
    note(brainRoot, 'msg-1', [agentCall], emitted)
    expect(emitted.some((e) => e.type === 'task_notification' && e.toolUseId === 'call_agent')).toBe(true)
    const agentResultsBefore = resultsFor(emitted, 'call_agent').length

    note(brainRoot, 'msg-2', sendCall(SUB), emitted)
    markAntigravityForegroundTurnEnded(PARENT)
    expect(resultsFor(emitted, 'call_send')).toEqual([])

    // The second run is still writing: the old terminal record must not count, nor a half line.
    const [sys, plan, image, ...rest] = runRecords(6, edited)
    appendFileSync(subTranscript, sys + plan + image.slice(0, 40))
    note(brainRoot, 'msg-2', [], emitted)
    expect(resultsFor(emitted, 'call_send')).toEqual([])

    appendFileSync(subTranscript, image.slice(40) + rest.join(''))
    note(brainRoot, 'msg-2', [], emitted)

    const sendResults = resultsFor(emitted, 'call_send')
    expect(sendResults).toHaveLength(1)
    expect(sendResults[0]).toMatchObject({ messageId: 'msg-2', delta: { summary: '', savedImagePaths: [edited] } })
    // The first run's card is left as it was.
    expect(resultsFor(emitted, 'call_agent')).toHaveLength(agentResultsBefore)
    expect(emitted.filter((e) => e.type === 'task_notification')).toHaveLength(1)
  })

  it('follows the resumed run after the tracker was disposed', () => {
    const { brainRoot, subTranscript, edited } = setup()
    const emitted: AgentEvent[] = []
    note(brainRoot, 'msg-2', sendCall(SUB), emitted)
    appendFileSync(subTranscript, runRecords(6, edited).join(''))
    note(brainRoot, 'msg-2', [], emitted)
    expect(resultsFor(emitted, 'call_send').map((r) => r.delta)).toEqual([
      expect.objectContaining({ summary: '', savedImagePaths: [edited] }),
    ])
  })

  it('ignores a SendMessage to a recipient with no transcript', () => {
    const { brainRoot, subTranscript, edited } = setup()
    const emitted: AgentEvent[] = []
    note(brainRoot, 'msg-2', sendCall('x/../sub-sid'), emitted)
    note(brainRoot, 'msg-3', sendCall('someone-else'), emitted)
    appendFileSync(subTranscript, runRecords(6, edited).join(''))
    note(brainRoot, 'msg-3', [], emitted)
    expect(resultsFor(emitted, 'call_send')).toEqual([])
    expect(emitted.filter((e) => e.type.startsWith('task_'))).toEqual([])
  })

  it('stops following a SendMessage that failed', () => {
    const { brainRoot, subTranscript, edited } = setup()
    const emitted: AgentEvent[] = []
    note(brainRoot, 'msg-2', sendCall(SUB, 'call_send', true), emitted)
    appendFileSync(subTranscript, runRecords(6, edited).join(''))
    note(brainRoot, 'msg-2', [], emitted)
    expect(resultsFor(emitted, 'call_send')).toEqual([])
  })

  it('gives a run to the latest SendMessage sent to that subagent', () => {
    const { brainRoot, subTranscript, edited } = setup()
    const emitted: AgentEvent[] = []
    note(brainRoot, 'msg-2', sendCall(SUB, 'call_send'), emitted)
    note(brainRoot, 'msg-2', sendCall(SUB, 'call_send_again'), emitted)
    appendFileSync(subTranscript, runRecords(6, edited).join(''))
    note(brainRoot, 'msg-2', [], emitted)
    expect(resultsFor(emitted, 'call_send')).toEqual([])
    expect(resultsFor(emitted, 'call_send_again').map((r) => r.delta.savedImagePaths)).toEqual([[edited]])
  })

  it('leaves a message to a subagent still on its first run to the Agent card', () => {
    const { brainRoot, subTranscript, edited } = setup()
    const [sys, plan, ...firstRest] = runRecords(0, join(brainRoot, PARENT, 'desk.jpg'))
    writeFileSync(subTranscript, sys + plan)
    const emitted: AgentEvent[] = []
    note(brainRoot, 'msg-1', [agentCall], emitted)
    note(brainRoot, 'msg-1', sendCall(SUB), emitted)
    appendFileSync(subTranscript, firstRest.join('') + runRecords(6, edited).join(''))
    note(brainRoot, 'msg-1', [], emitted)
    expect(resultsFor(emitted, 'call_send')).toEqual([])
    expect(emitted.some((e) => e.type === 'task_notification' && e.toolUseId === 'call_agent')).toBe(true)
  })
})
