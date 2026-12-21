import { useEffect, useState } from 'react'
import { Hammer } from 'lucide-react'
import type { SectionDef } from '../components/Section'
import { Btn, Row, Out } from '../components/kit'
import { callHost } from '../lib/host-rpc'

function Demo() {
  const [messages, setMessages] = useState<string[]>([])

  useEffect(() => {
    return window.superone.backend.on<{ text?: string }>('tool-log', (value) => {
      if (value?.text) setMessages((items) => [String(value.text), ...items].slice(0, 5))
    })
  }, [])

  return (
    <div>
      <Row>
        <Btn
          onClick={() =>
            void callHost('sendPrompt', {
              text: 'Call the showcase__show_message tool with text="Hello from the agent 👋".',
            })
          }
        >
          Ask agent → show_message
        </Btn>
        <Btn
          variant="ghost"
          onClick={() =>
            void callHost('sendPrompt', {
              text: 'Call the showcase__confirm_action tool with action="Deploy to staging". I will confirm it inline.',
            })
          }
        >
          Ask agent → confirm_action
        </Btn>
        <Btn
          variant="ghost"
          onClick={() =>
            void callHost('sendPrompt', {
              text: 'Call the showcase__bump_counter tool with by=3.',
            })
          }
        >
          Ask agent → bump_counter
        </Btn>
      </Row>
      <Out>
        {messages.length
          ? messages.map((m) => `• ${m}`).join('\n')
          : 'Ask the agent to call a tool — handler output appears here.\n\n' +
            'show_message  → Node MiniApp Host + WebView event\n' +
            'confirm_action → intercept + result renderer (HITL)\n' +
            'bump_counter  → standalone (runs with panel closed)'}
      </Out>
    </div>
  )
}

const react = `export function activate(context: SuperOneMiniAppContext) {
  context.subscriptions.push(context.tools.handle('show_message', (args) => {
    context.events.emit('tool-log', { text: args.text })
    return { success: true, summary: String(args.text).slice(0, 40) }
  }))
}

function ToolHost() {
  const [log, setLog] = useState<string[]>([])

  useEffect(() => {
    return window.superone.backend.on<{ text: string }>('tool-log', (payload) => {
      setLog((l) => [payload.text, ...l])
    })
  }, [])

  return (
    <>
      <button onClick={() => void window.superone.agent.sendPrompt('Call showcase__show_message with text=hi')}>
        Ask agent
      </button>
      <pre>{log.join('\\n')}</pre>
    </>
  )
}`

const vanilla = `export function activate(context) {
  context.tools.handle('show_message', (args) => {
    context.events.emit('tool-log', { text: args.text })
    return { success: true, summary: args.text.slice(0, 40) }
  })
}

superone.backend.on('tool-log', (payload) => {
  out.textContent = payload.text
})`

export const toolsSection: SectionDef = {
  id: 'tools',
  icon: Hammer,
  title: 'Agent-Facing Tools',
  api: 'MiniApp Host context.tools',
  blurb:
    'All computation runs in the Node MiniApp Host; WebViews only present state and collect HITL input.',
  Demo,
  react,
  vanilla,
}
