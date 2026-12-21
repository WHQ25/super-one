import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MINIAPP_DEV_SERVER_FILE, type MiniAppManifest } from '@superone/shared/miniapp-types'

export interface GeneratedFile {
  path: string
  content: string
}

export interface TemplateOptions {
  name: string
  manifest: MiniAppManifest
}

const DTS_MARKER = 'miniapp-author-api.d.ts'
const COMPOSER_API_REFERENCE = /^(?:import|export) type (?:\{[^}]*\}|\*)(?: as \w+)? from '\.\/composer-api';?\n/gm
const LAYOUT_API_REFERENCE = /^import type \{[^}]*\} from '\.\/layout-session-api';?\n/gm

function sharedDtsFromModule(): string | null {
  // Desktop Vitest loads workspace files through Vite, so import.meta.url is
  // not a file URL there. Skip it instead of throwing while the module loads.
  if (!import.meta.url.startsWith('file:')) return null
  try {
    return join(dirname(fileURLToPath(import.meta.url)), '../../../shared/src')
  } catch {
    return null
  }
}

function sharedDtsFromCwd(): string | null {
  let dir = process.cwd()
  for (let i = 0; i < 8; i += 1) {
    const candidate = join(dir, 'packages', 'shared', 'src')
    if (existsSync(join(candidate, DTS_MARKER))) return candidate
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  return null
}

function defaultSharedDtsDir(): string {
  const fromModule = sharedDtsFromModule()
  if (fromModule && existsSync(join(fromModule, DTS_MARKER))) return fromModule
  const fromCwd = sharedDtsFromCwd()
  if (fromCwd) return fromCwd
  throw new Error('mini-app shared declarations were not found')
}

function readDts(fileName: string, sharedDtsDir?: string): string {
  return readFileSync(join(sharedDtsDir ?? defaultSharedDtsDir(), fileName), 'utf-8')
}

function withComposerApi(dts: string, composerDts: string): string {
  return `${composerDts}\n${dts.replace(COMPOSER_API_REFERENCE, '')}`
}

export function generateSuperoneDts(sharedDtsDir?: string): string {
  const authorDts = readDts('miniapp-author-api.d.ts', sharedDtsDir)
  const composerDts = readDts('composer-api.d.ts', sharedDtsDir)
  const layoutDts = readDts('layout-session-api.d.ts', sharedDtsDir)
  const body = withComposerApi(authorDts.replace(LAYOUT_API_REFERENCE, ''), composerDts).replace(/^export /gm, '')
  const layoutBody = layoutDts.replace(/^export /gm, '')
  return `${layoutBody}\n${body}\ndeclare global {\n  interface Window {\n    superone: SuperOne\n  }\n}\n\nexport {}\n`
}

export function generateHostDts(sharedDtsDir?: string): string {
  const hostDts = readDts('miniapp-host-api.d.ts', sharedDtsDir)
  return hostDts
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

function generateVanillaHtml(name: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${name}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: system-ui, sans-serif;
      padding: 24px;
      background: var(--background, #fafaf9);
      color: var(--foreground, #1c1917);
    }
    h1 { font-size: 20px; margin-bottom: 16px; }
    #output { display: flex; flex-direction: column; gap: 8px; }
  </style>
</head>
<body>
  <h1>${name}</h1>
  <div id="output"></div>
  <script type="module">
    const out = document.getElementById('output')
    if (window.superone?.backend) {
      window.superone.backend.on('ready', (payload) => {
        if (out) out.textContent = JSON.stringify(payload)
      })
      window.superone.backend.call('ping').then((res) => {
        if (out) out.textContent = JSON.stringify(res)
      }).catch(() => {})
    }
  </script>
</body>
</html>`
}

function generatePlaceholderHtml(name: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${name}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: system-ui, sans-serif;
      padding: 24px;
      background: var(--background, #fafaf9);
      color: var(--foreground, #1c1917);
    }
    h1 { font-size: 20px; margin-bottom: 16px; }
    p { color: var(--muted-foreground, #78716c); font-size: 14px; }
  </style>
</head>
<body>
  <h1>${name}</h1>
  <p>Run <code>bun run build</code> to see the React app.</p>
</body>
</html>`
}

function generateVanillaHostEntry(): string {
  return `export async function activate(context) {
  context.subscriptions.push(
    context.rpc.handle('ping', async () => ({ ok: true, environmentId: context.environment.environmentId })),
  )
  context.events.emit('ready', { appId: context.appId })
}

export async function deactivate() {}
`
}

function generateReactHostEntry(): string {
  return `import type { SuperOneMiniAppContext } from './superone-host'

export async function activate(context: SuperOneMiniAppContext) {
  context.subscriptions.push(
    context.rpc.handle('ping', async () => ({ ok: true, environmentId: context.environment.environmentId })),
  )
  context.events.emit('ready', { appId: context.appId })
}

export async function deactivate() {}
`
}

function generatePackageJson(name: string): string {
  const pkg = {
    name: slugify(name),
    private: true,
    type: 'module',
    scripts: {
      dev: 'vite',
      build: 'vite build && bun build src/node.ts --target=node --format=esm --outfile=dist/node.js',
    },
    dependencies: {
      react: '^19.1.0',
      'react-dom': '^19.1.0',
    },
    devDependencies: {
      '@tailwindcss/vite': '^4.1.8',
      '@types/react': '^19.1.6',
      '@types/react-dom': '^19.1.6',
      '@vitejs/plugin-react': '^4.5.2',
      tailwindcss: '^4.1.8',
      typescript: '^5.8.3',
      vite: '^6.3.5',
    },
  }
  return JSON.stringify(pkg, null, 2) + '\n'
}

function generateViteConfig(): string {
  const imports = [
    "import { readFileSync, rmSync, writeFileSync } from 'node:fs'",
    "import { fileURLToPath } from 'node:url'",
    "import { defineConfig, type Plugin } from 'vite'",
    "import react from '@vitejs/plugin-react'",
    "import tailwindcss from '@tailwindcss/vite'",
  ]
  return `${imports.join('\n')}

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const manifest = JSON.parse(readFileSync(here('public/manifest.json'), 'utf-8')) as { templates?: Record<string, string> }
const pages = ['index.html', ...Object.values(manifest.templates ?? {})]

function superoneDevServer(): Plugin {
  const file = here('${MINIAPP_DEV_SERVER_FILE}')
  return {
    name: 'superone-dev-server',
    apply: 'serve',
    config(config) {
      const port = config.server?.port ?? 5173
      return { server: { port, strictPort: true, hmr: { protocol: 'ws', host: 'localhost', clientPort: port } } }
    },
    configureServer(server) {
      const remove = () => rmSync(file, { force: true })
      server.httpServer?.once('listening', () => {
        writeFileSync(file, JSON.stringify({ url: \`http://localhost:\${server.config.server.port}\` }))
      })
      server.httpServer?.once('close', remove)
      process.once('exit', remove)
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), superoneDevServer()],
  base: './',
  build: {
    outDir: 'dist',
    rollupOptions: { input: Object.fromEntries(pages.map((page) => [page.replace(/\\.html$/, ''), here(page)])) },
  },
})
`
}

function generateTsconfig(): string {
  const config = {
    compilerOptions: {
      target: 'ES2020',
      module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      outDir: 'dist',
    },
    include: ['src'],
  }
  return JSON.stringify(config, null, 2) + '\n'
}

function generateReactEntryHtml(name: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${name}</title>
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/src/main.tsx"></script>
</body>
</html>
`
}

function generateReactMain(): string {
  return [
    "import { StrictMode } from 'react'",
    "import { createRoot } from 'react-dom/client'",
    "import App from './App'",
    "import './index.css'",
    '',
    "createRoot(document.getElementById('root')!).render(",
    '  <StrictMode>',
    '    <App />',
    '  </StrictMode>,',
    ')',
    '',
  ].join('\n')
}

function generateReactApp(name: string): string {
  return `import { useEffect, useState } from 'react'

function App() {
  const [status, setStatus] = useState('connecting')

  useEffect(() => {
    window.superone.backend
      .call<{ ok: boolean }>('ping')
      .then((res) => setStatus(res.ok ? 'connected' : 'error'))
      .catch(() => setStatus('error'))
  }, [])

  return (
    <div className="p-6 font-sans">
      <h1 className="text-xl font-bold mb-2">${name}</h1>
      <p className="text-sm opacity-70">{status}</p>
    </div>
  )
}

export default App
`
}

export function generateVanillaFiles(opts: TemplateOptions): GeneratedFile[] {
  const manifest: MiniAppManifest = { ...opts.manifest, apiVersion: 2 }
  return [
    { path: 'manifest.json', content: JSON.stringify(manifest, null, 2) },
    { path: 'index.html', content: generateVanillaHtml(opts.name) },
    { path: 'node.js', content: generateVanillaHostEntry() },
  ]
}

export function generateReactFiles(opts: TemplateOptions, sharedDtsDir?: string): GeneratedFile[] {
  const manifest: MiniAppManifest = { ...opts.manifest, apiVersion: 2 }
  const placeholderHtml = generatePlaceholderHtml(opts.name)
  return [
    { path: 'public/manifest.json', content: JSON.stringify(manifest, null, 2) },
    { path: 'package.json', content: generatePackageJson(opts.name) },
    { path: 'vite.config.ts', content: generateViteConfig() },
    { path: 'tsconfig.json', content: generateTsconfig() },
    { path: 'index.html', content: generateReactEntryHtml(opts.name) },
    { path: 'src/main.tsx', content: generateReactMain() },
    { path: 'src/App.tsx', content: generateReactApp(opts.name) },
    { path: 'src/node.ts', content: generateReactHostEntry() },
    { path: 'src/superone.d.ts', content: generateSuperoneDts(sharedDtsDir) },
    { path: 'src/superone-host.d.ts', content: generateHostDts(sharedDtsDir) },
    { path: 'src/index.css', content: '@import "tailwindcss";\n' },
    { path: '.gitignore', content: `node_modules\ndist\n${MINIAPP_DEV_SERVER_FILE}\n` },
    { path: 'dist/manifest.json', content: JSON.stringify(manifest, null, 2) },
    { path: 'dist/index.html', content: placeholderHtml },
    { path: 'dist/node.js', content: generateVanillaHostEntry() },
  ]
}
