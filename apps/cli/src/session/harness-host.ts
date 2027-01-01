/**
 * CLI host wiring for the harness kernel (`@superone/runtime/harness`).
 *
 * The kernel is host-agnostic; this module supplies the CLI's answers to its
 * injection seams: harness filesystem root (`~/.superone/harness`, shared with
 * desktop), release version, binary discovery, R2→npm tarball installer, auth.
 *
 * Node identity/state still lives under `~/.superone/node` — only runtime
 * binaries share the harness root with the desktop app.
 */

import { existsSync } from 'node:fs'
import {
  createManagedTarballInstaller,
  isCursorSdkAvailable,
  probeExternalCliVersion,
  resolveCursorApiKeyPlain,
  resolveExternalCommand,
  resolveHarnessHomeRoot,
  setHarnessReleaseVersionProvider,
  type HarnessAuthProbe,
  type HarnessKernelDeps,
  type HarnessRuntimeResolver,
  type ResolvedAutoRuntime,
} from '@superone/runtime/harness'
import { resolveSdkClaudeBinary } from '@superone/claude'
import { resolveCliReleaseVersion } from '../cli-release-version'
import { isClaudeRuntimeRunnable, resolveClaudeBinaryPath } from './claude-turn-runner'
import { isCodexBinaryOverrideRunnable, resolveCodexBinaryPath } from './codex-turn-runner'
import { consumerForHarness } from '../provider/resolve-service'
import type { ProviderStore } from '../provider/provider-store'

// Managed artifact paths are pinned to the CLI release version.
setHarnessReleaseVersionProvider(resolveCliReleaseVersion)

function envBinaryExists(envName: string): boolean {
  const v = process.env[envName]?.trim()
  return Boolean(v && existsSync(v))
}

export const cliHarnessResolver: HarnessRuntimeResolver = {
  resolveBinary(id, harnesses) {
    if (id === 'claude') return resolveClaudeBinaryPath({ harnesses })
    if (id === 'codex') return resolveCodexBinaryPath({ harnesses })
    if (id === 'cursor') {
      // In-process SDK — no host binary path; readiness uses isRunnableWithoutCatalog.
      return null
    }
    // External harnesses (acp-grok / opencode) run whatever the catalog stored.
    const command = harnesses.get(id).command
    return command && existsSync(command) ? command : null
  },

  isRunnableWithoutCatalog(id) {
    if (id === 'claude') return isClaudeRuntimeRunnable()
    if (id === 'codex') return isCodexBinaryOverrideRunnable()
    if (id === 'acp-grok') return envBinaryExists('SUPERONE_ACP_BINARY')
    if (id === 'cursor') return isCursorSdkAvailable()
    if (id === 'dsh') return false
    return envBinaryExists('SUPERONE_OPENCODE_BINARY')
  },

  autoRuntime(id): ResolvedAutoRuntime | null {
    if (id === 'claude') {
      const sdk = resolveSdkClaudeBinary()
      if (sdk && existsSync(sdk)) return { command: sdk, source: 'agent-sdk-optional' }
      return null
    }
    // codex: env pin or PATH
    const fromEnv = resolveCodexBinaryPath({})
    if (fromEnv) {
      return { command: fromEnv, source: 'env-or-catalog', runtimeVersion: probeExternalCliVersion(fromEnv) }
    }
    // Keep the launcher symlink: Codex updates move it to another release directory.
    const fromPath = resolveExternalCommand(undefined, ['codex'], { preserveSymlinks: true })
    if (fromPath) {
      return { command: fromPath, source: 'path', runtimeVersion: probeExternalCliVersion(fromPath) }
    }
    return null
  },
}

/** Provider-credential auth probe backed by the node's ProviderStore. */
export function cliHarnessAuthProbe(
  providers: ProviderStore | null | undefined,
): HarnessAuthProbe | null {
  if (!providers) {
    // Still allow CURSOR_API_KEY without a provider store.
    return {
      hasCredentialFor(id) {
        if (id === 'cursor' && resolveCursorApiKeyPlain()) {
          return { ok: true, reason: 'CURSOR_API_KEY' }
        }
        return null
      },
    }
  }
  return {
    hasCredentialFor(id) {
      if (id === 'cursor') {
        if (resolveCursorApiKeyPlain()) return { ok: true, reason: 'CURSOR_API_KEY' }
        return null
      }
      const consumer = consumerForHarness(id)
      if (!consumer) return null
      const binding = providers.listBindings().find((b) => b.consumer === consumer)
      if (binding?.credentialId) {
        const cred = providers.listCredentials().find((c) => c.id === binding.credentialId)
        if (cred) return { ok: true, reason: `provider binding ${consumer}` }
      }
      // Any credential that can serve this harness consumer family
      if (providers.listCredentials().length > 0) {
        return { ok: true, reason: 'node has provider credentials' }
      }
      return null
    },
  }
}

/** Assemble the kernel dependency bundle for this node. */
export function cliHarnessDeps(providers?: ProviderStore | null): HarnessKernelDeps {
  const releaseVersion = resolveCliReleaseVersion()
  return {
    // Shared with desktop: ~/.superone/harness (or SUPERONE_HARNESS_HOME).
    home: { root: resolveHarnessHomeRoot() },
    releaseVersion,
    resolver: cliHarnessResolver,
    // Same R2 → npm tarball path as desktop (createManagedTarballInstaller).
    installer: createManagedTarballInstaller({
      releaseVersion,
      log: {
        info: (m) => process.stderr.write(`${m}\n`),
        warn: (m) => process.stderr.write(`${m}\n`),
      },
    }),
    auth: cliHarnessAuthProbe(providers),
  }
}
