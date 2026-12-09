# Grok ACP host integration

SuperOne launches the user's `grok agent stdio` as an ACP agent. Both hosts run
the shared driver `packages/acp/src/acp-runtime.ts`: desktop through
`session/backends/acp-backend.ts`, the node through
`packages/acp/src/resident-runner.ts`. A shared driver does not mean the two
hosts expose every control equally.

See [permissions](grok-acp-permissions.md), [progressive notifications](grok-xai-ext-notifications.md)
and [backlog](backlog.md). This document describes code behavior, not a historical
capability count or a release checklist.

## Shared driver

- Initialize advertises ask-user and exit-plan extensions and the `superone`
  client identity. For Grok, host text-filesystem and terminal delegation are
  disabled: Grok uses its own local tools, including binary image reads. Other
  ACP agents can still use SuperOne's filesystem/terminal bridge.
- Session create/load passes MCP descriptors, explicit permission booleans and
  optional reasoning effort. Resume uses session load where supported.
- Cached-token/API-key authentication is noninteractive. Interactive login runs
  through the separate settings flow and must not stall session setup.
- Standard ACP messages become `AgentEvent`; xAI notifications supply workflow,
  child-agent, background-task, usage and settings state that is absent from the
  ordinary tool acknowledgement.
- The ACP runtime updates its plan state after `session/set_mode` succeeds.
  The session permission chip is written before that RPC. The permission
  baseline and reasoning effort remain separate.
- Cancellation asks the agent to stop and has a bounded local stop fallback so
  a missing upstream terminal response does not leave Stop permanently active.

## MCP controls

`authenticateMcp` calls `x.ai/mcp/auth_trigger` using `session_id` and
`server_name`, and checks the returned failure. The Grok MCP popup can expose
Log In when authentication is needed.

`reconnectMcp` removes and reattaches the selected server through the runtime's
server-update API; resending an identical list would not reliably restart it.
Server status, initialization progress, tools-changed and servers-updated
notifications maintain the runtime catalog. User MCP descriptors and the host's
own injected MCP server remain separate authorization domains.

## Queued messages and background output

Queued steer uses `x.ai/interject`. The host admits the message immediately
and Grok merges it into the live turn at the next safe point; the turn is not
cancelled. The queue has no separate steer-soon action. Self-minted
interjection IDs suppress the echoed user message. A host queue remains as
fallback when interjection is unavailable.

An agent-initiated wake can produce assistant content while no host prompt is
active. The runtime creates a wake scope on content and closes it on durable
`turn_completed`, an orphan stop or the next host prompt. Usage-only updates do
not create empty assistant bubbles. Slash-launched workflows can synthesize a
card through `packages/chat-core/src/host-workflow-card.ts` even without a launch
tool call in the transcript.

A live Grok monitor keeps the session status at `background` after the turn that
started it ends, until the last monitor reports a terminal `task_notification`.
Current monitors are classified from `monitor_description`; older ones from a
`[monitor] ` command prefix. The chat status bar lists a running Monitor next to
the bash, agent, and workflow chips. Bash, workflow, and goal tasks do not use
this status hold.

## CLI/node boundary

The node keeps one agent process per session between turns, with the driver's
initialize (ask and exit-plan extensions, host filesystem and terminal off for
Grok, folder trust auto-granted), noninteractive authentication, resume,
interjection self-echo filtering and suggestions. Its client version is
`resolveCliReleaseVersion()`. Before each prompt it applies the turn's
permission mode (`x.ai/yolo_mode_changed`) and model; MCP login and reconnect,
effort and fork stay desktop-only. Queued steer goes through `x.ai/interject`
and splits the reply around the steered message, as on desktop. With no one to
answer, question, plan and elicitation prompts are cancelled. Production turns
use the harness-stored `grok` binary with args `agent stdio`, resolved again on
each turn; a changed launch restarts the agent and resumes its session.

Do not enable a capability flag on the strength of desktop support alone.
The remaining node and extension work is recorded in [backlog](backlog.md).

## Verification

Use the scoped ACP runtime, permission, xAI mapper and backend tests for changes
here. Shared reducers cover workflow-card synthesis; mobile prompt components
cover phone presentation separately. A checked-in live JSON-RPC trace is not a
substitute for these tests and is not currently a release gate.
