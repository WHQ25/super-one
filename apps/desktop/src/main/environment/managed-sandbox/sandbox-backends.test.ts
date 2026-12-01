import { describe, expect, it } from 'vitest'
import type { ProcessRunner } from './process-runner'
import { containerBackend, defaultSandboxBackends, sbxBackend, type SandboxLaunch } from './sandbox-backends'
import { sandboxDockerfile, sandboxGuiDockerfile, sandboxImageTag } from './sandbox-image'

function recorder(reply: (command: string, args: readonly string[]) => { code?: number; stdout?: string; stderr?: string } = () => ({})) {
  const calls: Array<{ command: string; args: string[]; input?: string }> = []
  const run: ProcessRunner = async (command, args, opts) => {
    calls.push({ command, args: [...args], ...(opts?.input ? { input: opts.input } : {}) })
    const out = reply(command, args)
    return { code: out.code ?? 0, stdout: out.stdout ?? '', stderr: out.stderr ?? '' }
  }
  return { run, calls }
}

const launch: SandboxLaunch = {
  name: 'superone-bot-4f2a9c1e',
  image: 'superone-bot-sandbox-gui:1.2.3',
  port: 49_201,
  guiPort: 49_202,
  mounts: [
    { host: '/Users/me/.superone/bots/b1', container: '/home/superone/.superone/bots/b1' },
    { host: '/Users/me/.superone/bots/shared', container: '/home/superone/.superone/bots/shared', readOnly: true },
  ],
  nodeArgs: ['--label', 'Crawler (sandbox)'],
  user: { uid: 501, gid: 20 },
}

describe('container backend', () => {
  it('runs the image with loopback-only ports, the two mounts and nothing else from this machine', async () => {
    const { run, calls } = recorder((_command, args) => (args[0] === 'network' && args[1] === 'inspect' ? { code: 1, stderr: 'no such network' } : {}))
    await containerBackend('docker', run).create(launch)
    // Its own network first, so no other container reaches the node or the display inside it.
    expect(calls.slice(0, 2).map((call) => call.args)).toEqual([
      ['network', 'inspect', 'superone-bot-4f2a9c1e'],
      ['network', 'create', '--label', 'superone.bot-sandbox=1', 'superone-bot-4f2a9c1e'],
    ])
    const args = calls[2]!.args
    expect(calls[2]!.command).toBe('docker')
    expect(args.slice(0, 5)).toEqual(['run', '--detach', '--name', 'superone-bot-4f2a9c1e', '--hostname'])
    expect(args).toEqual(expect.arrayContaining(['--network', 'superone-bot-4f2a9c1e']))
    expect(args).toEqual(expect.arrayContaining(['--publish', '127.0.0.1:49201:7788', '--publish', '127.0.0.1:49202:6080']))
    expect(args).toEqual(expect.arrayContaining([
      '--volume', '/Users/me/.superone/bots/b1:/home/superone/.superone/bots/b1',
      '--volume', '/Users/me/.superone/bots/shared:/home/superone/.superone/bots/shared:ro',
    ]))
    expect(args).toEqual(expect.arrayContaining(['--user', '501:20', '--security-opt', 'no-new-privileges']))
    expect(args.slice(-3)).toEqual(['superone-bot-sandbox-gui:1.2.3', '--label', 'Crawler (sandbox)'])
    // No SSH agent, Docker socket or home folder.
    expect(args.join(' ')).not.toMatch(/SSH_AUTH_SOCK|docker\.sock|--privileged|\/Users\/me:/)
  })

  it('maps the user with keep-id on podman', async () => {
    const { run, calls } = recorder()
    await containerBackend('podman', run).create(launch)
    // The network is there already: it is not made twice.
    expect(calls.map((call) => call.args[0])).toEqual(['network', 'run'])
    expect(calls[1]!.args).toContain('--userns=keep-id')
    expect(calls[1]!.args).not.toContain('--user')
    expect(calls[1]!.args).toEqual(expect.arrayContaining(['--network', 'superone-bot-4f2a9c1e']))
  })

  it('moves a sandbox made on the shared network onto its own, and leaves the others as they are', async () => {
    const name = 'superone-bot-4f2a9c1e'
    const moves = (inspected: string, fail?: string) => {
      const { run, calls } = recorder((_command, args) => {
        if (args[0] === 'container') return { stdout: inspected }
        if (args[0] === 'network' && args[1] === 'inspect') return { code: 1 }
        if (fail && args.join(' ').startsWith(fail)) return { code: 1, stderr: 'refused' }
        return {}
      })
      return { backend: containerBackend('docker', run), done: () => calls.filter((call) => call.args[0] === 'network' && call.args[1] !== 'inspect').map((call) => call.args.join(' ')) }
    }
    // Docker's default bridge: joined to its own network before it leaves the shared one.
    const shared = moves('bridge bridge \n')
    const undo = await shared.backend.isolate!(name)
    expect(shared.done()).toEqual([`network create --label superone.bot-sandbox=1 ${name}`, `network connect ${name} ${name}`, `network disconnect bridge ${name}`])
    // Undone, it is where it was.
    await undo!()
    expect(shared.done().slice(3)).toEqual([`network connect bridge ${name}`, `network disconnect ${name} ${name}`])
    // Already on its own, with a leftover: only the leftover goes.
    const half = moves(`bridge bridge ${name} \n`)
    await (await half.backend.isolate!(name))!()
    expect(half.done()).toEqual([`network disconnect bridge ${name}`, `network connect bridge ${name}`])
    const own = moves(`${name} ${name} \n`)
    expect(await own.backend.isolate!(name)).toBeNull()
    expect(own.done()).toEqual([])
    // Rootless Podman: a namespace of its own, nothing shared and nothing to connect.
    const rootless = moves('slirp4netns \n')
    expect(await rootless.backend.isolate!(name)).toBeNull()
    expect(rootless.done()).toEqual([])
    // It cannot join: it stays where it was, and the caller hears why.
    const stuck = moves('bridge bridge \n', 'network connect')
    await expect(stuck.backend.isolate!(name)).rejects.toThrow('docker network failed (exit 1): refused')
    expect(stuck.done().some((call) => call.startsWith('network disconnect'))).toBe(false)
  })

  it('removes the sandbox\'s network with it', async () => {
    const { run, calls } = recorder((_command, args) => (args[0] === 'network' ? { code: 1, stderr: 'network not found' } : {}))
    await containerBackend('docker', run).remove('superone-bot-4f2a9c1e')
    expect(calls.map((call) => call.args.join(' '))).toEqual(['rm --force superone-bot-4f2a9c1e', 'network rm superone-bot-4f2a9c1e'])
  })

  it('reads state, builds from stdin and reports failures with the CLI output', async () => {
    const { run, calls } = recorder((_command, args) => {
      if (args[0] === 'container' && args.at(-1) === 'gone') return { code: 1, stderr: 'No such container' }
      if (args[0] === 'container' && args.at(-1) === 'up') return { stdout: 'true\n' }
      if (args[0] === 'container') return { stdout: 'false\n' }
      if (args[0] === 'start') return { code: 125, stderr: 'Error: port is already allocated' }
      return {}
    })
    const docker = containerBackend('docker', run)
    expect(await docker.state('gone')).toBe('missing')
    expect(await docker.state('up')).toBe('running')
    expect(await docker.state('down')).toBe('stopped')
    await docker.buildImage('superone-bot-sandbox:1.2.3', 'FROM node:22')
    expect(calls.at(-1)).toEqual({ command: 'docker', args: ['build', '--pull', '-t', 'superone-bot-sandbox:1.2.3', '-'], input: 'FROM node:22' })
    await expect(docker.start('down')).rejects.toThrow('docker start failed (exit 125): Error: port is already allocated')
  })

  it('does not take a daemon that is down for a missing container', async () => {
    const { run } = recorder(() => ({ code: 1, stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' }))
    await expect(containerBackend('docker', run).state('superone-bot-1')).rejects.toThrow('docker container inspect failed')
    const podman = recorder(() => ({ code: 125, stderr: 'Error: no container with name or ID "x" found: no such container' }))
    expect(await containerBackend('podman', podman.run).state('x')).toBe('missing')
  })

  it('counts a missing CLI as not installed', async () => {
    const { run } = recorder(() => ({ code: 127, stderr: 'spawn docker ENOENT' }))
    expect(await containerBackend('docker', run).available()).toBe(false)
  })
})

describe('sbx backend', () => {
  it('creates from the image as a template with the SSH agent off, then starts it', async () => {
    const { run, calls } = recorder()
    await sbxBackend(run).create(launch)
    expect(calls.map((call) => `${call.command} ${call.args[0]}`)).toEqual(['sbx create', 'sbx start'])
    const args = calls[0]!.args
    expect(args).toEqual(expect.arrayContaining(['--template', 'superone-bot-sandbox-gui:1.2.3', '--no-ssh-agent', '--publish', '127.0.0.1:49201:7788']))
    expect(args).toEqual(expect.arrayContaining(['--mount', '/Users/me/.superone/bots/shared:/home/superone/.superone/bots/shared:ro']))
    expect(args.slice(-3)).toEqual(['--', '--label', 'Crawler (sandbox)'])
  })

  it('prefers sbx, then Docker, then Podman', () => {
    expect(defaultSandboxBackends(recorder().run).map((backend) => backend.id)).toEqual(['sbx', 'docker', 'podman'])
  })
})

describe('sandbox image', () => {
  it('installs the published CLI at this version and runs it as a node on the sandbox port', () => {
    const dockerfile = sandboxDockerfile('1.2.3-alpha.4')
    expect(dockerfile).toContain('npm install -g @super-one/cli@1.2.3-alpha.4')
    expect(dockerfile).toContain('ENTRYPOINT ["/usr/bin/tini","--","superone","start","--foreground","--host","0.0.0.0","--port","7788"]')
    expect(dockerfile).not.toMatch(/^COPY|^ADD/m)
    expect(sandboxImageTag('1.2.3+build', true)).toBe('superone-bot-sandbox-gui:1.2.3-build')
  })

  it('adds a display served as noVNC in the GUI variant', () => {
    const dockerfile = sandboxGuiDockerfile('superone-bot-sandbox:1.2.3')
    expect(dockerfile).toMatch(/^FROM superone-bot-sandbox:1\.2\.3$/m)
    expect(dockerfile).toContain('xvfb fluxbox x11vnc novnc websockify')
    expect(dockerfile).toContain("'exec superone \"$@\"'")
    expect(dockerfile).toContain('EXPOSE 6080')
  })
})
