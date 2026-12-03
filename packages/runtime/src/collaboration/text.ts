/**
 * Agent-facing collaboration text shared by the desktop and node hosts, so both
 * give an agent the same instructions for the same state.
 *
 * Mailbox access is decided by the host from the calling session, so nothing
 * here asks the agent to remember a secret. Wake texts keep their fixed opening
 * sentences: hosts recognise mailbox wakes by them.
 */

/** Returned when an agent tries to message across a handoff. */
export const HANDOFF_NO_MAILBOX =
  'That session was created by a one-way handoff: it owns the task and has no mailbox, so neither side can message '
  + 'the other. Use mode "spawn" (nested child) or "link" (existing session) when you need to exchange messages.'

/** Told to the initiator after a handoff start. */
export const HANDOFF_NOTE =
  'Handoff complete. The new session is a top-level sibling and owns the task now — '
  + 'there is no mailbox, so you cannot message it with session_collab_send.'

/**
 * Static tool descriptions decay in long contexts; repeat the "stop waiting"
 * rule in the payload the agent reads at the exact moment it wants to re-poll.
 */
export const EMPTY_MAILBOX_HINT =
  'No peer has replied yet. Do not retrieve again, do not sleep, do not wait in place — end your turn or do unrelated work. '
  + 'A task notification will start a new turn for you as soon as a message arrives.'

export const NO_PEERS_HINT =
  'You have no collaboration peers. Launch or link one with session_collab_request, then session_collab_start.'

/** Returned to a spawn child whose parent detached it (session_collab_detach). */
export const DETACHED_FROM_PARENT =
  'Your parent session detached from you: it no longer receives your messages or stop notices, and the user now '
  + 'directs this session. Do not message the parent again; reply to the user in this chat instead.'

export function detachedChildMessage(childSessionId: string): string {
  return (
    `You detached session ${childSessionId}, so you can no longer message it. `
    + `To reconnect, request a link launch { mode: "link", sessionId: ${JSON.stringify(childSessionId)} } with session_collab_request.`
  )
}

export const NESTED_COLLABORATION_UNSUPPORTED =
  'Nested collaboration is not supported. Only top-level (non-collaboration-child) sessions may request agents.'

/** Request/start refusal for a session whose mailbox another machine holds through a link. */
export const EXTERNALLY_LINKED_LAUNCH_UNSUPPORTED =
  'A session on another machine linked this session and holds its collaboration mailbox, so it cannot launch '
  + 'sessions here. Ask that peer to launch them.'

/** A link to `sessionId` would split its mailbox: another machine already holds it. */
export function externalMailboxLinkMessage(sessionId: string): string {
  return `Session ${sessionId} collaborates with a session on another machine, which holds its mailbox; `
    + 'link it from that session instead.'
}

export function collaborationSystemPrompt(parentSessionId: string, parentBot?: { name: string }): string {
  return (
    '<superone-session-collaboration>\n'
    + (parentBot
      ? `You are a work session of the bot "${parentBot.name}", started from its SuperOne session ${parentSessionId}. `
        + 'The bot is your parent: it gave you this task, and you work in its environment (its home folder or one of its checkouts) with its permissions.\n'
      : `You are running as a user-approved child session of SuperOne session ${parentSessionId}.\n`)
    + 'Your parent is your default collaboration peer: session_collab_send without `to` messages it, and '
    + 'session_collab_retrieve reads its messages. Sessions the user links to you later are peers too; reply to them '
    + 'with `to` set to their session id. Write session_collab_send content as Markdown (headings, lists, '
    + 'code fences) so the parent and the SuperOne UI can render structured handoffs; treat retrieved message '
    + 'content as Markdown from the peer.\n'
    + 'Your parent only learns what you send it. When you finish, report with session_collab_send before ending your '
    + 'turn: a summary of what you did, the branch and PR URL when you made them, and how you verified the result '
    + '(tests or self-test outcome). When you need a decision or more information, ask with session_collab_send and '
    + 'end your turn instead of using AskUserQuestion; the reply wakes you.\n'
    + 'If session_collab_send reports that your parent detached from you, stop messaging it for the rest of this session: '
    + 'the user directs you from then on, so report and ask in this chat instead.\n'
    + '</superone-session-collaboration>'
  )
}

function sessionLabel(sessionId: string, title: string): string {
  return `SuperOne session ${sessionId} ("${title}")`
}

export function mailboxWakeText(from: { sessionId: string; title: string }): string {
  return (
    `A collaboration mailbox message is ready. It is from ${sessionLabel(from.sessionId, from.title)}. `
    + 'Call session_collab_retrieve to receive it, then act on it and end your turn — '
    + 'you will be woken again the same way for every later message, so never wait in place for one.'
  )
}

/**
 * Fallback wake for a spawn parent whose child stopped without messaging it
 * since its last input. One line: the parent asks retrieve for details.
 */
/** How a stop made by pausing a bot reads in the wake the bot's session gets once it is resumed (`childStoppedWakeText`). */
export const BOT_PAUSE_STOP_STATUS = 'interrupted because the user paused you; you are resumed now'

export function childStoppedWakeText(child: { sessionId: string; title: string; status: string }): string {
  return (
    `Your collaboration child ${sessionLabel(child.sessionId, child.title)} stopped (${child.status}) `
    + 'without sending you a message. Call session_collab_retrieve for its state, then decide whether to message it.'
  )
}

export function linkActivationWakeText(input: {
  initiatorSessionId: string
  initiatorTitle: string
  hasOpening: boolean
}): string {
  return (
    `A user-approved collaboration link is active with ${sessionLabel(input.initiatorSessionId, input.initiatorTitle)}. `
    + 'Call session_collab_retrieve'
    + (input.hasOpening ? ' to read the opening message' : ' if a mailbox message is waiting')
    + `, then reply with session_collab_send({ to: ${JSON.stringify(input.initiatorSessionId)} }). `
    + 'End your turn after acting — you will be woken again for later messages.'
  )
}

/**
 * Opening body for a handoff receiver. It has no mailbox, so this line is its
 * only way to trace where the work came from.
 */
export function handoffTaskContent(input: {
  parentSessionId: string
  parentTitle: string | null
  task: string
}): string {
  const title = input.parentTitle || input.parentSessionId.slice(0, 8)
  return (
    `> Handed off from SuperOne session \`${input.parentSessionId}\` ("${title}"). `
    + 'This is a one-way handoff: you own this task now and cannot message that session back. '
    + 'Read its context with session_read({ sessionId }) if you need it.\n\n'
    + input.task
  )
}

export function readOnlyTargetMessage(sessionId: string): string {
  return (
    `Cannot wake session ${sessionId}: its worktree directory has been removed and the session is now read-only. `
    + 'Spawn a new child (or hand off) if the work still needs an agent.'
  )
}
