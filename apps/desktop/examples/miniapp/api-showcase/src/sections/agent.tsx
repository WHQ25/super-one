import { useEffect, useState } from 'react'
import { Bot } from 'lucide-react'
import type { SectionDef } from '../components/Section'
import { Btn, Row, Out } from '../components/kit'
import { callHost } from '../lib/host-rpc'

function Demo() {
  const [out, setOut] = useState(
    'Agent APIs run on the controller frontend via window.superone.agent.*',
  )

  useEffect(() => {
    return window.superone.agent.onContextConsumed(() => {
      setOut('Context was consumed by a sent message.')
    })
  }, [])

  return (
    <div>
      <Row>
        <Btn
          onClick={async () => {
            await callHost('sendPrompt', {
              text: 'Explain what the SuperOne mini-app bridge is in one sentence.',
            })
            setOut('Prefilled the chat input — the user decides to send.')
          }}
        >
          agent.sendPrompt()
        </Btn>
        <Btn
          variant="ghost"
          onClick={async () => {
            await callHost('setContext', {
              summary: 'showcase selection',
              content: 'Three files:\n- src/App.tsx\n- src/node.ts\n- manifest.json',
              mode: 'inject',
              color: '#c4873a',
            })
            setOut('Attached an inject-mode context chip to the chat input.')
          }}
        >
          agent.setContext()
        </Btn>
        <Btn
          variant="ghost"
          onClick={async () => {
            await callHost('clearContext')
            setOut('Context chip cleared.')
          }}
        >
          agent.clearContext()
        </Btn>
      </Row>
      <Out>{out}</Out>
    </div>
  )
}

const react = `useEffect(() => {
  return window.superone.agent.onContextConsumed(() => {
    setOut('Context consumed')
  })
}, [])

<button onClick={() => void window.superone.agent.sendPrompt('Summarize the selected files')}>
  Ask the agent
</button>`

const vanilla = `superone.agent.sendPrompt('Analyze this data and summarize')

superone.agent.setContext({
  summary: '3 files selected',
  content: 'src/a.ts\\nsrc/b.ts\\nsrc/c.ts',
  mode: 'inject',
  color: '#4a7fbf'
})

const off = superone.agent.onContextConsumed(() => {
  out.textContent = 'Context consumed'
})

superone.agent.clearContext()`

export const agentSection: SectionDef = {
  id: 'agent',
  icon: Bot,
  title: 'Agent',
  api: 'window.superone.agent',
  blurb:
    'Prefill the chat input and attach context cards directly from the controller frontend.',
  Demo,
  react,
  vanilla,
}
