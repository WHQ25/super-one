import type { EnvironmentCapabilities } from './capabilities'
import type { MeshDescriptorMember } from './mesh-tool-schema'
import type { HandshakeGenerations } from './protocol'

export type EnvironmentOs = 'darwin' | 'linux' | 'windows'

export interface ExecutionEnvironmentPlatform {
  os: EnvironmentOs
  arch: string
}

/**
 * Authoritative descriptor for one SuperOne execution environment
 * (local desktop runtime or remote superone instance).
 */
export interface ExecutionEnvironmentDescriptor {
  environmentId: string
  /**
   * Earlier ids of this environment that references may still carry (a
   * desktop's local id from before its node identity became canonical).
   */
  environmentAliases?: string[]
  label: string
  platform: ExecutionEnvironmentPlatform
  /**
   * JavaScript runtime version on the node (`process.version`), not the SuperOne
   * CLI package version. See `cliVersion` for the product release string.
   */
  nodeVersion: string
  /**
   * SuperOne CLI release version (lockstep with desktop, e.g. `0.49.5-alpha`).
   * Optional for older nodes; clients treat missing as unknown.
   */
  cliVersion?: string
  protocolVersion: number
  capabilities: EnvironmentCapabilities
  /** Optional handshake ranges; older peers may omit these. */
  generations?: HandshakeGenerations
  /** Node instance public-key fingerprint (hex). Local may omit until keying is wired. */
  nodePublicKeyFingerprint?: string
  /**
   * Absolute root of this environment's session sync zone, in its own path
   * separator (`<nodeHome>/sync`). Present iff the node serves the artifact methods. The
   * desktop compares foreign paths against it textually and never resolves
   * it locally (`docs/architecture/session-sync-zone.md` §2).
   */
  syncRoot?: string
  /**
   * Hardware and OS, collected once per node process (so refreshed by a
   * restart or upgrade). Older nodes omit it.
   */
  machine?: EnvironmentMachine
  /**
   * Other devices in this node's mesh, with the capabilities they offer and
   * the subset this caller holds. Omitted when this node is not in a mesh.
   */
  members?: MeshDescriptorMember[]
}

/** Static facts an agent uses to pick a machine. Fields a host cannot read are omitted. */
export interface EnvironmentMachine {
  /** Human-readable OS name and version, e.g. `macOS 26.0`, `Ubuntu 24.04.1 LTS`. */
  os: string
  cpuModel?: string
  cpuCores: number
  memoryBytes: number
  /** GPU model names. */
  gpus?: string[]
  /** The same GPUs with what else the host can read about them. Older nodes omit it. */
  gpuDetails?: EnvironmentGpu[]
}

export interface EnvironmentGpu {
  name: string
  /** GPU cores, which Apple GPUs report. */
  cores?: number
  /** The GPU's own memory. Apple GPUs have none and use the system memory. */
  memoryBytes?: number
}

/** How busy one GPU is. `name` matches `EnvironmentGpu.name`; values the host cannot read are omitted. */
export interface EnvironmentGpuLoad {
  name: string
  /** Whole-number busy share, 0–100. */
  percent?: number
  usedMemoryBytes?: number
}

/**
 * What changes while a node runs, read on demand through `environment.status`.
 * `cpuPercent` and `gpus` are present only when the caller asked for them (`sampleCpu: true`, `sampleGpu: true`).
 */
export interface EnvironmentLiveStatus {
  freeMemoryBytes: number
  /** Whole-number busy share, 0–100, from one short sample. */
  cpuPercent?: number
  /** GPUs whose load the host can read. */
  gpus?: EnvironmentGpuLoad[]
}

/** What an `environment.status` call asks for beyond free memory. Older nodes ignore what they do not know. */
export interface EnvironmentStatusRequest {
  sampleCpu?: boolean
  sampleGpu?: boolean
}

/** A machine's load as the desktop shows it. Null is a value the host did not give. */
export interface EnvironmentUsageSample {
  totalBytes: number | null
  freeBytes: number | null
  cpuPercent: number | null
  gpus?: EnvironmentGpuLoad[]
}

/** Well-known constant for the in-process desktop environment before identity is persisted. */
export const LOCAL_ENVIRONMENT_LABEL = 'This computer'
