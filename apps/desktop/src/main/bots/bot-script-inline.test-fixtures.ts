import type * as ChildProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { compileFunction, constants } from 'node:vm'

/**
 * Runs behavior scripts in the test process. The host tests route many messages,
 * each through several scripts, and starting a Node process that loads TypeScript
 * for every one took most of their time. The runner and its worker code are the real
 * ones; only the process between them is gone. Messages still cross as JSON.
 * Real processes are covered by bot-behaviors-service.test.ts.
 *
 * Node caches the modules by path, so a script must not change under one path.
 */
const require = createRequire(import.meta.url)
const childProcess = require('node:child_process') as { spawn: typeof ChildProcess.spawn }
const spawnProcess = childProcess.spawn as (command: string, args: string[], options: ChildProcess.SpawnOptions) => ChildProcess.ChildProcess

function spawn(command: string, args: string[], options: ChildProcess.SpawnOptions) {
  // Checks pass flags for their sandbox, which needs a process of its own.
  if (command !== process.execPath || args[0] !== '-e') return spawnProcess(command, args, options)
  const child = new EventEmitter()
  const worker = new EventEmitter()
  let alive = true
  const deliver = (to: EventEmitter, message: unknown) => {
    const text = JSON.stringify(message)
    setImmediate(() => { if (alive) to.emit('message', JSON.parse(text)) })
  }
  compileFunction(args[1]!, ['process', 'require'], { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER })(
    Object.assign(worker, { send: (message: unknown) => deliver(child, message) }),
    require,
  )
  return Object.assign(child, {
    send: (message: unknown) => deliver(worker, message),
    kill: () => { alive = false },
  })
}

// Replaced on the module itself, so it also reaches code imported before this file.
childProcess.spawn = spawn as unknown as typeof ChildProcess.spawn
syncBuiltinESMExports()
