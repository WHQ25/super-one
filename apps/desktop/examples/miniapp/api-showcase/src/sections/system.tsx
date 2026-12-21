import { useState } from 'react'
import { Wrench } from 'lucide-react'
import type { SectionDef } from '../components/Section'
import { Btn, Row, Out } from '../components/kit'
import { callHost } from '../lib/host-rpc'

function Demo() {
  const [out, setOut] = useState('Reveal folders, open links, use the clipboard — all Node-side.')

  return (
    <div>
      <Row>
        <Btn
          onClick={async () => {
            await callHost('reveal')
            setOut('Revealing the project folder in the OS file manager…')
          }}
        >
          host.revealInFolder()
        </Btn>
        <Btn
          variant="ghost"
          onClick={async () => {
            await callHost('openLink', { url: 'https://github.com/WHQ25/super-one' })
            setOut('Opening external link (host shows a confirm dialog)…')
          }}
        >
          host.openExternal()
        </Btn>
        <Btn
          variant="ghost"
          onClick={async () => {
            await callHost('copy', { text: 'Copied from API Showcase ✨' })
            setOut('Wrote to clipboard.')
          }}
        >
          clipboard.write()
        </Btn>
        <Btn
          variant="ghost"
          onClick={async () => {
            try {
              setOut('clipboard.read() → ' + (await callHost<string>('paste')))
            } catch (e) {
              setOut('Denied: ' + (e as Error).message)
            }
          }}
        >
          clipboard.read()
        </Btn>
      </Row>
      <Out>{out}</Out>
    </div>
  )
}

const react = `const { rootPath } = await window.superone.backend.call<{ rootPath: string }>('get-workspace-root')
if (window.superone.capabilities.revealInFolder) {
  await window.superone.host.revealInFolder(rootPath)
}

<button onClick={() => void window.superone.host.toast('Sync finished', 'success')}>
  Toast
</button>`

const vanilla = `const info = await superone.backend.call('get-workspace-root')
if (superone.capabilities.revealInFolder) {
  await superone.host.revealInFolder(info.rootPath)
}

await superone.host.openExternal('https://docs.example.com')
await superone.host.clipboard.write('Hello, world!')
await superone.host.toast('Sync finished', 'success')`

export const systemSection: SectionDef = {
  id: 'system',
  icon: Wrench,
  title: 'System & Clipboard',
  api: 'context.host',
  blurb:
    'revealInFolder / openExternal (confirmed) / clipboard (permission prompt) / toast — none of them need a mounted WebView.',
  Demo,
  react,
  vanilla,
}
