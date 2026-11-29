/**
 * The sandbox image: the published CLI (`@super-one/cli`) at this desktop's
 * version, run as a node on all interfaces inside the sandbox; the backend
 * publishes its port on this machine's loopback only. Built from a Dockerfile
 * on stdin (no build context, nothing from this machine copied in).
 *
 * The GUI variant adds a display (Xvfb, fluxbox) served as noVNC.
 */

import { SANDBOX_GUI_PORT, SANDBOX_NODE_PORT } from '@superone/shared/bot-sandbox'

/** The user's home inside the sandbox; the node expands `~` to it. */
export const SANDBOX_HOME = '/home/superone'

export const SANDBOX_IMAGE_REPOSITORY = 'superone-bot-sandbox'

export function sandboxImageTag(cliVersion: string, gui: boolean): string {
  const version = cliVersion.replace(/[^A-Za-z0-9_.-]/g, '-')
  return `${SANDBOX_IMAGE_REPOSITORY}${gui ? '-gui' : ''}:${version}`
}

const NODE_COMMAND = ['start', '--foreground', '--host', '0.0.0.0', '--port', String(SANDBOX_NODE_PORT)]

export function sandboxDockerfile(cliVersion: string): string {
  return [
    'FROM node:22-bookworm-slim',
    'RUN apt-get update \\',
    ' && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends git ca-certificates curl openssh-client python3 make g++ tini \\',
    ' && rm -rf /var/lib/apt/lists/*',
    `RUN npm install -g @super-one/cli@${cliVersion} && npm cache clean --force`,
    // Any uid the backend runs the node as may write its home.
    `RUN mkdir -p ${SANDBOX_HOME}/.superone && chmod -R 0777 ${SANDBOX_HOME}`,
    `ENV HOME=${SANDBOX_HOME} npm_config_update_notifier=false`,
    `WORKDIR ${SANDBOX_HOME}`,
    `EXPOSE ${SANDBOX_NODE_PORT}`,
    `ENTRYPOINT ${JSON.stringify(['/usr/bin/tini', '--', 'superone', ...NODE_COMMAND])}`,
    '',
  ].join('\n')
}

export function sandboxGuiDockerfile(baseTag: string): string {
  const script = [
    '#!/bin/sh',
    'set -e',
    'Xvfb :99 -screen 0 1440x900x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &',
    'sleep 1',
    'fluxbox >/tmp/fluxbox.log 2>&1 &',
    'x11vnc -display :99 -forever -shared -nopw -localhost -rfbport 5900 >/tmp/x11vnc.log 2>&1 &',
    `websockify --web /usr/share/novnc ${SANDBOX_GUI_PORT} localhost:5900 >/tmp/novnc.log 2>&1 &`,
    'exec superone "$@"',
  ]
  return [
    `FROM ${baseTag}`,
    'RUN apt-get update \\',
    ' && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends xvfb fluxbox x11vnc novnc websockify \\',
    ' && rm -rf /var/lib/apt/lists/*',
    `RUN printf '%s\\n' ${script.map((line) => `'${line.replace(/'/g, `'"'"'`)}'`).join(' ')} > /usr/local/bin/superone-gui && chmod +x /usr/local/bin/superone-gui`,
    'ENV DISPLAY=:99',
    `EXPOSE ${SANDBOX_GUI_PORT}`,
    `ENTRYPOINT ${JSON.stringify(['/usr/bin/tini', '--', '/usr/local/bin/superone-gui', ...NODE_COMMAND])}`,
    '',
  ].join('\n')
}
