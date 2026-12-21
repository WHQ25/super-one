# window.superone.agent — Agent Interaction API (v2)

Frontend-side. Available on `window.superone.agent` inside mini-app WebViews.

Agent interaction runs directly on the controller client scoped to `(environmentId, sessionId)`, so it works uniformly for both local desktop and remote node sessions without touching the backend process.

## sendPrompt

Prefills the chat input of the session holding this mini-app. The user decides whether to send.

```js
await window.superone.agent.sendPrompt('Analyze this data and create a summary')
```

## setContext

Attaches a context card to the chat input.

```js
await window.superone.agent.setContext({
  summary: '3 files selected',
  content: 'src/a.ts\nsrc/b.ts\nsrc/c.ts',
  mode: 'inject',
  color: '#4a7fbf',
})
```

| Field | Required | Meaning |
|---|---|---|
| `summary` | yes | Short label on the chip |
| `content` | yes | Text delivered to the agent |
| `mode` | no | `'inject'` (default) attaches automatically; `'suggest'` needs user opt-in |
| `color` | no | Chip color |

## clearContext

```js
await window.superone.agent.clearContext()
```

## onContextConsumed

Fires when the attached context card goes out with a sent user message.

```js
const off = window.superone.agent.onContextConsumed(() => {
  status.textContent = 'Context sent'
})
```
