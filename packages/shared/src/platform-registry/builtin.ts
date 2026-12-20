import type { ProviderModelEnv } from '../agent-types'
import { ENABLE_TOOL_SEARCH_ENV } from './effective-endpoints'
import { PROTOCOL_ROUTE, protocolRoute, PROXY_TRANSFORMERS_ENV, type WireProtocol } from './protocols'
import type { EndpointModel, Platform, ServiceEndpoint } from './types'

// --- endpoint helpers ---------------------------------------------------------

/**
 * Turn a plan-relative path prefix into a route override, or nothing when it already lands on the
 * protocol's standard route.
 *
 * Prefixes are how these vendors actually differ: one host serving Claude at `/api/anthropic` and
 * OpenAI at `/api/coding/paas/v4` is the norm, not the exception — every builtin plan here shares a
 * single origin across its endpoints.
 */
function routes(protocol: WireProtocol, prefix: string): Pick<ServiceEndpoint, 'routes'> {
  const route = `${prefix.replace(/\/+$/, '')}${PROTOCOL_ROUTE[protocol]}`
  return route === protocolRoute(protocol) ? {} : { routes: { [protocol]: route } }
}

function anthropic(
  prefix: string,
  opts: { extraEnv?: Record<string, string>; modelMapping?: ProviderModelEnv; models?: EndpointModel[]; id?: string } = {},
): ServiceEndpoint {
  const extraEnv = {
    [ENABLE_TOOL_SEARCH_ENV]: 'true',
    ...opts.extraEnv,
  }
  const defaults = {
    extraEnv,
    ...(opts.modelMapping ? { modelMapping: opts.modelMapping } : {}),
  }
  return {
    id: opts.id ?? 'anthropic',
    protocols: ['anthropic-messages'],
    ...routes('anthropic-messages', prefix),
    defaults,
    models: opts.models,
  }
}

function openaiChat(
  prefix: string,
  opts: { extraEnv?: Record<string, string>; modelMapping?: ProviderModelEnv; models?: EndpointModel[]; id?: string } = {},
): ServiceEndpoint {
  const defaults =
    opts.extraEnv || opts.modelMapping ? { extraEnv: opts.extraEnv, modelMapping: opts.modelMapping } : undefined
  return {
    id: opts.id ?? 'openai',
    protocols: ['openai-chat'],
    ...routes('openai-chat', prefix),
    defaults,
    models: opts.models,
  }
}

// --- shared model mappings ----------------------------------------------------

// mimo-v2.6-pro serves 1M context once the id carries the `[1m]` suffix (mimo.mi.com Claude Code guide).
const XIAOMI_MODELS: ProviderModelEnv = {
  default: { id: 'mimo-v2.6-pro[1m]', name: 'MiMo V2.6 Pro' },
  opus: { id: 'mimo-v2.6-pro[1m]', name: 'MiMo V2.6 Pro' },
  sonnet: { id: 'mimo-v2.6-pro[1m]', name: 'MiMo V2.6 Pro' },
  haiku: { id: 'mimo-v2.6-pro', name: 'MiMo V2.6 Pro' },
}

const BAILIAN_CODING_PLAN_MODELS: ProviderModelEnv = {
  default: { id: 'qwen3.7-plus', name: 'Qwen 3.7 Plus' },
  opus: { id: 'qwen3.7-plus', name: 'Qwen 3.7 Plus' },
  sonnet: { id: 'qwen3.7-plus', name: 'Qwen 3.7 Plus' },
  haiku: { id: 'qwen3.7-plus', name: 'Qwen 3.7 Plus' },
  subagent: { id: 'qwen3.7-plus', name: 'Qwen 3.7 Plus' },
}

const BAILIAN_TOKEN_PLAN_MODELS: ProviderModelEnv = {
  default: { id: 'qwen3.8-flash', name: 'Qwen 3.8 Flash' },
  opus: { id: 'qwen3.8-flash', name: 'Qwen 3.8 Flash' },
  sonnet: { id: 'qwen3.8-flash', name: 'Qwen 3.8 Flash' },
  haiku: { id: 'qwen3.6-flash', name: 'Qwen 3.6 Flash' },
  subagent: { id: 'qwen3.8-flash', name: 'Qwen 3.8 Flash' },
}

const BAILIAN_API_MODELS: ProviderModelEnv = {
  default: { id: 'qwen3.7-max', name: 'Qwen 3.7 Max' },
  opus: { id: 'qwen3.7-max', name: 'Qwen 3.7 Max' },
  sonnet: { id: 'qwen3.7-max', name: 'Qwen 3.7 Max' },
  haiku: { id: 'qwen3.6-flash', name: 'Qwen 3.6 Flash' },
  subagent: { id: 'qwen3.7-max', name: 'Qwen 3.7 Max' },
}

const GLM_MODELS: ProviderModelEnv = {
  default: { id: 'glm-5.3[1m]', name: 'GLM-5.3' },
  opus: { id: 'glm-5.3[1m]', name: 'GLM-5.3' },
  sonnet: { id: 'glm-5.3[1m]', name: 'GLM-5.3' },
  haiku: { id: 'glm-5.3-flash[1m]', name: 'GLM-5.3 Flash' },
}

const MINIMAX_MODELS: ProviderModelEnv = {
  default: { id: 'MiniMax-M3[1m]', name: 'MiniMax M3' },
  opus: { id: 'MiniMax-M3[1m]', name: 'MiniMax M3' },
  sonnet: { id: 'MiniMax-M3[1m]', name: 'MiniMax M3' },
  haiku: { id: 'MiniMax-M3[1m]', name: 'MiniMax M3' },
}

// Ark's pay-as-you-go "recommended" coding model: a rolling id (1M context) that Ark upgrades weekly,
// so it survives the dated doubao-seed-* snapshots being retired.
const DOUBAO_MODELS: ProviderModelEnv = {
  default: { id: 'doubao-seed-evolving', name: 'Doubao Seed Evolving' },
  opus: { id: 'doubao-seed-evolving', name: 'Doubao Seed Evolving' },
  sonnet: { id: 'doubao-seed-evolving', name: 'Doubao Seed Evolving' },
  haiku: { id: 'doubao-seed-evolving', name: 'Doubao Seed Evolving' },
  subagent: { id: 'doubao-seed-evolving', name: 'Doubao Seed Evolving' },
}

/**
 * Curated video model lists. These live on their own endpoints because `resolveEndpointModels`
 * treats a curated `models` array as a full replacement for the catalog list — putting them on the
 * shared chat/image endpoint would wipe out its catalog-driven models. models.dev carries no video
 * models for volcengine / openai / google, so a curated list is the only way these resolve at all.
 */
const SEEDANCE_MODELS: EndpointModel[] = [
  { id: 'doubao-seedance-2-0-260128', name: 'Seedance 2.0', tasks: ['video'] },
  { id: 'doubao-seedance-2-0-fast-260128', name: 'Seedance 2.0 Fast', tasks: ['video'] },
  { id: 'doubao-seedance-1-5-pro-250428', name: 'Seedance 1.5 Pro', tasks: ['video'] },
  { id: 'doubao-seedance-1-0-pro-250528', name: 'Seedance 1.0 Pro', tasks: ['video'] },
  { id: 'doubao-seedance-1-0-lite-t2v-250428', name: 'Seedance 1.0 Lite (T2V)', tasks: ['video'] },
  { id: 'doubao-seedance-1-0-lite-i2v-250428', name: 'Seedance 1.0 Lite (I2V)', tasks: ['video'] },
]

const SORA_MODELS: EndpointModel[] = [
  { id: 'sora-2', name: 'Sora 2', tasks: ['video'] },
  { id: 'sora-2-pro', name: 'Sora 2 Pro', tasks: ['video'] },
]

const VEO_MODELS: EndpointModel[] = [
  { id: 'veo-3.1-generate', name: 'Veo 3.1', tasks: ['video'] },
  { id: 'veo-3.1-fast-generate-preview', name: 'Veo 3.1 Fast', tasks: ['video'] },
  { id: 'veo-3.0-generate-001', name: 'Veo 3.0', tasks: ['video'] },
  { id: 'veo-3.0-fast-generate-001', name: 'Veo 3.0 Fast', tasks: ['video'] },
  { id: 'veo-2.0-generate-001', name: 'Veo 2.0', tasks: ['video'] },
]

/** Own endpoint: a curated list replaces the catalog, so these cannot live on the chat endpoint. */
const OPENAI_AUDIO_MODELS: EndpointModel[] = [
  { id: 'gpt-4o-mini-tts', name: 'GPT-4o mini TTS', tasks: ['tts'] },
  { id: 'tts-1', name: 'TTS-1', tasks: ['tts'] },
  { id: 'tts-1-hd', name: 'TTS-1 HD', tasks: ['tts'] },
  { id: 'gpt-4o-mini-transcribe', name: 'GPT-4o mini Transcribe', tasks: ['asr'] },
  { id: 'gpt-4o-transcribe', name: 'GPT-4o Transcribe', tasks: ['asr'] },
  { id: 'whisper-1', name: 'Whisper', tasks: ['asr'] },
]

const GEMINI_SPEECH_MODELS: EndpointModel[] = [
  { id: 'gemini-3.8-flash-lite-tts', name: 'Gemini 3.8 Flash-Lite TTS', tasks: ['tts'] },
  { id: 'gemini-3.8-flash-tts', name: 'Gemini 3.8 Flash TTS', tasks: ['tts'] },
  { id: 'gemini-3.1-flash-tts-preview', name: 'Gemini 3.1 Flash TTS', tasks: ['tts'] },
  { id: 'gemini-2.5-flash-preview-tts', name: 'Gemini 2.5 Flash TTS', tasks: ['tts'] },
  { id: 'gemini-2.5-pro-preview-tts', name: 'Gemini 2.5 Pro TTS', tasks: ['tts'] },
  { id: 'gemini-3.5-transcribe', name: 'Gemini 3.5 Transcribe', tasks: ['asr'] },
]

/** Own endpoints, like audio: decision models are not in the catalog and never serve chat. */
const JEV_MODELS: EndpointModel[] = [
  { id: 'jev-1.13.0', name: 'Jev 1.13', tasks: ['decision'] },
  { id: 'jev-1.14.0', name: 'Jev 1.14', tasks: ['decision'] },
]

const OPENAI_DECISION_MODELS: EndpointModel[] = [
  { id: 'gpt-6-luna', name: 'GPT-6 Luna (Decisions)', tasks: ['decision'] },
]

const GEMINI_DECISION_MODELS: EndpointModel[] = [
  { id: 'gemini-decision-1', name: 'Gemini Decision 1', tasks: ['decision'] },
]

const ELEVENLABS_MODELS: EndpointModel[] = [
  { id: 'eleven_v4', name: 'Eleven v4', tasks: ['tts'] },
  { id: 'eleven_v4_turbo', name: 'Eleven v4 Turbo', tasks: ['tts'] },
  { id: 'eleven_v3', name: 'Eleven v3', tasks: ['tts'] },
  { id: 'eleven_multilingual_v2', name: 'Multilingual v2', tasks: ['tts'] },
  { id: 'eleven_flash_v2_5', name: 'Flash v2.5', tasks: ['tts'] },
  { id: 'eleven_turbo_v2_5', name: 'Turbo v2.5', tasks: ['tts'] },
  { id: 'scribe_v2', name: 'Scribe v2', tasks: ['asr'] },
  { id: 'scribe_v1', name: 'Scribe v1', tasks: ['asr'] },
]

const ARK_CODE_MODELS: ProviderModelEnv = {
  default: { id: 'ark-code-latest', name: 'Ark Code Latest' },
  opus: { id: 'ark-code-latest', name: 'Ark Code Latest' },
  sonnet: { id: 'ark-code-latest', name: 'Ark Code Latest' },
  haiku: { id: 'ark-code-latest', name: 'Ark Code Latest' },
  subagent: { id: 'ark-code-latest', name: 'Ark Code Latest' },
}

const KIMI_API_MODELS: ProviderModelEnv = {
  default: { id: 'kimi-k3[1m]', name: 'Kimi K3' },
  opus: { id: 'kimi-k3[1m]', name: 'Kimi K3' },
  sonnet: { id: 'kimi-k3[1m]', name: 'Kimi K3' },
  haiku: { id: 'kimi-k2.7-code', name: 'Kimi K2.7 Code' },
  subagent: { id: 'kimi-k3[1m]', name: 'Kimi K3' },
}

// Kimi Code membership. Plus / Pro / Max are the plans on sale; Andante / Moderato / Allegretto are
// the retired names they replaced (Andante→Plus without K3, Moderato→Plus, Allegretto→Pro). Pro and
// Max share one model set — Max only buys more quota — so they share constants below.
const KIMI_PLUS_MODELS: ProviderModelEnv = {
  default: { id: 'k3-256k', name: 'Kimi K3 (256K)' },
  opus: { id: 'k3-256k', name: 'Kimi K3 (256K)' },
  sonnet: { id: 'k3-256k', name: 'Kimi K3 (256K)' },
  haiku: { id: 'k3-256k', name: 'Kimi K3 (256K)' },
  subagent: { id: 'k3-256k', name: 'Kimi K3 (256K)' },
}

const KIMI_PLUS_ENDPOINT_MODELS: EndpointModel[] = [
  { id: 'k3', name: 'Kimi K3', tasks: ['chat'] },
  { id: 'k3-256k', name: 'Kimi K3 (256K)', tasks: ['chat'] },
  { id: 'kimi-for-coding', name: 'Kimi for Coding', tasks: ['chat'] },
]

const KIMI_PRO_MODELS: ProviderModelEnv = {
  default: { id: 'k3[1m]', name: 'Kimi K3' },
  opus: { id: 'k3[1m]', name: 'Kimi K3' },
  sonnet: { id: 'k3[1m]', name: 'Kimi K3' },
  haiku: { id: 'k3[1m]', name: 'Kimi K3' },
  subagent: { id: 'k3[1m]', name: 'Kimi K3' },
}

const KIMI_PRO_ENDPOINT_MODELS: EndpointModel[] = [
  ...KIMI_PLUS_ENDPOINT_MODELS,
  { id: 'kimi-for-coding-highspeed', name: 'Kimi for Coding HighSpeed', tasks: ['chat'] },
]

const KIMI_ANDANTE_MODELS: ProviderModelEnv = {
  default: { id: 'kimi-for-coding', name: 'Kimi for Coding' },
  opus: { id: 'kimi-for-coding', name: 'Kimi for Coding' },
  sonnet: { id: 'kimi-for-coding', name: 'Kimi for Coding' },
  haiku: { id: 'kimi-for-coding', name: 'Kimi for Coding' },
  subagent: { id: 'kimi-for-coding', name: 'Kimi for Coding' },
}

const KIMI_ANDANTE_ENDPOINT_MODELS: EndpointModel[] = [
  { id: 'kimi-for-coding', name: 'Kimi for Coding', tasks: ['chat'] },
]

const KIMI_MODERATO_MODELS: ProviderModelEnv = {
  default: { id: 'k3', name: 'Kimi K3' },
  opus: { id: 'k3', name: 'Kimi K3' },
  sonnet: { id: 'k3', name: 'Kimi K3' },
  haiku: { id: 'kimi-for-coding', name: 'Kimi for Coding' },
  subagent: { id: 'k3', name: 'Kimi K3' },
}

const KIMI_MODERATO_ENDPOINT_MODELS: EndpointModel[] = KIMI_PLUS_ENDPOINT_MODELS

const KIMI_ALLEGRETTO_MODELS: ProviderModelEnv = {
  default: { id: 'k3[1m]', name: 'Kimi K3' },
  opus: { id: 'k3[1m]', name: 'Kimi K3' },
  sonnet: { id: 'k3[1m]', name: 'Kimi K3' },
  haiku: { id: 'kimi-for-coding', name: 'Kimi for Coding' },
  subagent: { id: 'k3[1m]', name: 'Kimi K3' },
}

const KIMI_ALLEGRETTO_ENDPOINT_MODELS: EndpointModel[] = KIMI_PRO_ENDPOINT_MODELS

const KAT_CODER_MODELS: ProviderModelEnv = {
  default: { id: 'kat-coder-pro-v2.5', name: 'KAT-Coder Pro V2.5' },
  opus: { id: 'kat-coder-pro-v2.5', name: 'KAT-Coder Pro V2.5' },
  sonnet: { id: 'kat-coder-pro-v2.5', name: 'KAT-Coder Pro V2.5' },
  haiku: { id: 'kat-coder-pro-v2.5', name: 'KAT-Coder Pro V2.5' },
  subagent: { id: 'kat-coder-pro-v2.5', name: 'KAT-Coder Pro V2.5' },
}

const NVIDIA_MODELS: ProviderModelEnv = {
  default: { id: 'moonshotai/kimi-k3', name: 'Kimi K3' },
  opus: { id: 'moonshotai/kimi-k3', name: 'Kimi K3' },
  sonnet: { id: 'moonshotai/kimi-k3', name: 'Kimi K3' },
  haiku: { id: 'moonshotai/kimi-k3', name: 'Kimi K3' },
}

const CODING_TIMEOUT = { API_TIMEOUT_MS: '3000000' }
const DISABLE_NONESSENTIAL = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }
const EMPTY_AUTH_TOKEN = { ANTHROPIC_AUTH_TOKEN: '' }

const MINIMAX_EXTRA_ENV = {
  ...CODING_TIMEOUT,
  CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000',
  ...DISABLE_NONESSENTIAL,
  ...EMPTY_AUTH_TOKEN,
}

const KIMI_BASE_EXTRA_ENV = {
  ...CODING_TIMEOUT,
  ENABLE_TOOL_SEARCH: 'false',
  ...DISABLE_NONESSENTIAL,
  ...EMPTY_AUTH_TOKEN,
}

const KIMI_CTX_256K = {
  CLAUDE_CODE_AUTO_COMPACT_WINDOW: '262144',
  CLAUDE_CODE_MAX_CONTEXT_TOKENS: '262144',
}

const KIMI_CTX_1M = {
  CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1048576',
  CLAUDE_CODE_MAX_CONTEXT_TOKENS: '1048576',
}

// kimi-for-coding serves 1M on every tier; K3 is 256K on Plus / Moderato and 1M from Pro / Allegretto.
const KIMI_ANDANTE_EXTRA_ENV = {
  ...KIMI_BASE_EXTRA_ENV,
  ...KIMI_CTX_1M,
}

const KIMI_PLUS_EXTRA_ENV = {
  ...KIMI_BASE_EXTRA_ENV,
  ...KIMI_CTX_256K,
  CLAUDE_CODE_EFFORT_LEVEL: 'high',
}

const KIMI_PRO_EXTRA_ENV = {
  ...KIMI_BASE_EXTRA_ENV,
  ...KIMI_CTX_1M,
  CLAUDE_CODE_EFFORT_LEVEL: 'high',
}

const KIMI_MODERATO_EXTRA_ENV = KIMI_PLUS_EXTRA_ENV
const KIMI_ALLEGRETTO_EXTRA_ENV = KIMI_PRO_EXTRA_ENV

const KIMI_EXTRA_ENV = {
  ...KIMI_BASE_EXTRA_ENV,
  ...KIMI_CTX_1M,
  CLAUDE_CODE_EFFORT_LEVEL: 'max',
}

// Retired plans remain resolvable for existing credentials, but are not selectable.
export const LEGACY_KIMI_PLANS: Platform['plans'] = [
  {
    id: 'andante',
    name: 'Andante（已停售）',
    description: 'Kimi Code Andante（旧套餐，已停售）— kimi-for-coding，1M 上下文',
    auth: 'api-key',
    baseUrl: 'https://api.kimi.com',
    apiKeyUrl: 'https://www.kimi.com/code/console',
    endpoints: [
      anthropic('/coding', {
        extraEnv: KIMI_ANDANTE_EXTRA_ENV,
        modelMapping: KIMI_ANDANTE_MODELS,
        models: KIMI_ANDANTE_ENDPOINT_MODELS,
      }),
      openaiChat('/coding/v1', {
        modelMapping: KIMI_ANDANTE_MODELS,
        models: KIMI_ANDANTE_ENDPOINT_MODELS,
      }),
    ],
  },
  {
    id: 'moderato',
    name: 'Moderato（已停售）',
    description: 'Kimi Code Moderato（旧套餐，已停售，对应 Plus）— k3 / kimi-for-coding，K3 限 256k 上下文',
    auth: 'api-key',
    baseUrl: 'https://api.kimi.com',
    apiKeyUrl: 'https://www.kimi.com/code/console',
    endpoints: [
      anthropic('/coding', {
        extraEnv: KIMI_MODERATO_EXTRA_ENV,
        modelMapping: KIMI_MODERATO_MODELS,
        models: KIMI_MODERATO_ENDPOINT_MODELS,
      }),
      openaiChat('/coding/v1', {
        modelMapping: KIMI_MODERATO_MODELS,
        models: KIMI_MODERATO_ENDPOINT_MODELS,
      }),
    ],
  },
  {
    id: 'allegretto',
    name: 'Allegretto+（已停售）',
    description: 'Kimi Code Allegretto 及以上（旧套餐，已停售，对应 Pro）— k3[1m] / HighSpeed，最高 1M 上下文',
    auth: 'api-key',
    baseUrl: 'https://api.kimi.com',
    apiKeyUrl: 'https://www.kimi.com/code/console',
    endpoints: [
      anthropic('/coding', {
        extraEnv: KIMI_ALLEGRETTO_EXTRA_ENV,
        modelMapping: KIMI_ALLEGRETTO_MODELS,
        models: KIMI_ALLEGRETTO_ENDPOINT_MODELS,
      }),
      openaiChat('/coding/v1', {
        modelMapping: KIMI_ALLEGRETTO_MODELS,
        models: KIMI_ALLEGRETTO_ENDPOINT_MODELS,
      }),
    ],
  },
]

// --- built-in platforms -------------------------------------------------------

export const BUILTIN_PLATFORMS: Platform[] = [
  // Official subscription (OAuth) — Credential rows exist so bindings have a target, but hold no secret.
  {
    id: 'claude-official',
    brand: 'claude',
    name: 'Claude',
    description: 'Claude Pro / Max subscription via the official Anthropic login',
    catalogProviderId: 'anthropic',
    plans: [
      {
        id: 'subscription',
        name: 'Subscription',
        auth: 'oauth',
        baseUrl: '',
        endpoints: [anthropic('')],
      },
    ],
  },
  {
    id: 'openai-official',
    brand: 'openai',
    name: 'ChatGPT',
    description: 'ChatGPT Plus / Pro subscription via the official OpenAI login',
    catalogProviderId: 'openai',
    plans: [
      {
        id: 'subscription',
        name: 'Subscription',
        auth: 'oauth',
        baseUrl: '',
        endpoints: [{ id: 'responses', protocols: ['openai-responses'] }],
      },
    ],
  },
  {
    id: 'antigravity-official',
    brand: 'antigravity',
    name: 'Antigravity',
    description: 'Google Antigravity subscription and multi-account authentication',
    plans: [
      {
        id: 'subscription',
        name: 'Subscription',
        auth: 'oauth',
        baseUrl: '',
        endpoints: [],
      },
    ],
  },
  {
    id: 'grok-official',
    brand: 'grok',
    name: 'Grok',
    description: 'xAI Grok subscription via the official Grok login',
    plans: [
      {
        id: 'subscription',
        name: 'Subscription',
        auth: 'oauth',
        baseUrl: '',
        endpoints: [],
      },
    ],
  },
  {
    id: 'cursor-official',
    brand: 'cursor',
    name: 'Cursor',
    description: 'Cursor subscription and User API Key authentication',
    plans: [
      {
        id: 'subscription',
        name: 'Subscription',
        auth: 'oauth',
        baseUrl: '',
        endpoints: [],
      },
    ],
  },

  // Coding-plan model providers (Anthropic-protocol compatible)
  {
    id: 'zhipu-cn',
    brand: 'zhipu',
    name: 'GLM (CN)',
    description: '智谱 GLM 编程套餐 — 中国区，支持 Claude 协议兼容调用',
    catalogProviderId: 'zhipuai',
    plans: [
      {
        id: 'coding',
        name: 'Coding Plan',
        description: '智谱 GLM 编程套餐 — 中国区，支持 Claude 协议兼容调用',
        auth: 'api-key',
        baseUrl: 'https://open.bigmodel.cn',
        apiKeyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
        catalogProviderId: 'zhipuai-coding-plan',
        endpoints: [
          anthropic('/api/anthropic', {
            extraEnv: {
              ...CODING_TIMEOUT,
              CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000',
              ...DISABLE_NONESSENTIAL,
              ...EMPTY_AUTH_TOKEN,
            },
            modelMapping: GLM_MODELS,
          }),
          // Coding Plan OpenAI Chat Completions — not the pay-as-you-go /paas/v4 path.
          openaiChat('/api/coding/paas/v4', {
            modelMapping: GLM_MODELS,
          }),
        ],
      },
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://open.bigmodel.cn',
        apiKeyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
        catalogProviderId: 'zhipuai',
        endpoints: [
          anthropic('/api/anthropic', {
            extraEnv: {
              ...CODING_TIMEOUT,
              CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000',
              ...DISABLE_NONESSENTIAL,
              ...EMPTY_AUTH_TOKEN,
            },
            modelMapping: GLM_MODELS,
          }),
          openaiChat('/api/paas/v4', {
            modelMapping: GLM_MODELS,
          }),
        ],
      },
    ],
  },
  {
    id: 'zhipu-global',
    brand: 'zai',
    name: 'GLM (Global)',
    description: 'Zhipu GLM Code Plan — Global endpoint for international users',
    catalogProviderId: 'zai',
    plans: [
      {
        id: 'coding',
        name: 'Coding Plan',
        auth: 'api-key',
        baseUrl: 'https://api.z.ai',
        apiKeyUrl: 'https://z.ai/manage-apikey/apikey-list',
        catalogProviderId: 'zai-coding-plan',
        endpoints: [
          anthropic('/api/anthropic', {
            extraEnv: {
              ...CODING_TIMEOUT,
              CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000',
              ...DISABLE_NONESSENTIAL,
              ...EMPTY_AUTH_TOKEN,
            },
            modelMapping: GLM_MODELS,
          }),
          openaiChat('/api/coding/paas/v4', {
            modelMapping: GLM_MODELS,
          }),
        ],
      },
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://api.z.ai',
        apiKeyUrl: 'https://z.ai/manage-apikey/apikey-list',
        catalogProviderId: 'zai',
        endpoints: [
          anthropic('/api/anthropic', {
            extraEnv: {
              ...CODING_TIMEOUT,
              CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000',
              ...DISABLE_NONESSENTIAL,
              ...EMPTY_AUTH_TOKEN,
            },
            modelMapping: GLM_MODELS,
          }),
          openaiChat('/api/paas/v4', {
            modelMapping: GLM_MODELS,
          }),
        ],
      },
    ],
  },
  {
    id: 'kimi',
    brand: 'kimi',
    name: 'Kimi',
    description: 'Kimi Code — 编程套餐订阅，按会员档位区分模型与上下文配置',
    catalogProviderId: 'moonshotai',
    plans: [
      {
        id: 'plus',
        name: 'Plus',
        description: 'Kimi Code Plus — k3-256k / kimi-for-coding，K3 限 256k 上下文',
        auth: 'api-key',
        baseUrl: 'https://api.kimi.com',
        apiKeyUrl: 'https://www.kimi.com/code/console',
        endpoints: [
          anthropic('/coding', {
            extraEnv: KIMI_PLUS_EXTRA_ENV,
            modelMapping: KIMI_PLUS_MODELS,
            models: KIMI_PLUS_ENDPOINT_MODELS,
          }),
          openaiChat('/coding/v1', {
            modelMapping: KIMI_PLUS_MODELS,
            models: KIMI_PLUS_ENDPOINT_MODELS,
          }),
        ],
      },
      {
        id: 'pro',
        name: 'Pro',
        description: 'Kimi Code Pro — k3[1m] / HighSpeed，最高 1M 上下文',
        auth: 'api-key',
        baseUrl: 'https://api.kimi.com',
        apiKeyUrl: 'https://www.kimi.com/code/console',
        endpoints: [
          anthropic('/coding', {
            extraEnv: KIMI_PRO_EXTRA_ENV,
            modelMapping: KIMI_PRO_MODELS,
            models: KIMI_PRO_ENDPOINT_MODELS,
          }),
          openaiChat('/coding/v1', {
            modelMapping: KIMI_PRO_MODELS,
            models: KIMI_PRO_ENDPOINT_MODELS,
          }),
        ],
      },
      {
        id: 'max',
        name: 'Max',
        description: 'Kimi Code Max — 与 Pro 同模型集，额度更高',
        auth: 'api-key',
        baseUrl: 'https://api.kimi.com',
        apiKeyUrl: 'https://www.kimi.com/code/console',
        endpoints: [
          anthropic('/coding', {
            extraEnv: KIMI_PRO_EXTRA_ENV,
            modelMapping: KIMI_PRO_MODELS,
            models: KIMI_PRO_ENDPOINT_MODELS,
          }),
          openaiChat('/coding/v1', {
            modelMapping: KIMI_PRO_MODELS,
            models: KIMI_PRO_ENDPOINT_MODELS,
          }),
        ],
      },
    ],
  },
  {
    id: 'moonshot',
    brand: 'moonshot',
    name: 'Moonshot',
    description: 'Moonshot 开放平台 — 按量计费 API',
    catalogProviderId: 'moonshotai',
    plans: [
      {
        id: 'cn',
        name: '中国版',
        description: 'Moonshot 开放平台 API — 按量计费，中国区端点',
        auth: 'api-key',
        baseUrl: 'https://api.moonshot.cn',
        apiKeyUrl: 'https://platform.kimi.com/console/api-keys',
        catalogProviderId: 'moonshotai',
        endpoints: [
          anthropic('/anthropic', {
            extraEnv: KIMI_EXTRA_ENV,
            modelMapping: KIMI_API_MODELS,
          }),
          openaiChat('/v1', {
            modelMapping: KIMI_API_MODELS,
          }),
        ],
      },
      {
        id: 'global',
        name: 'Global',
        description: 'Moonshot Open Platform API — pay-as-you-go, global endpoint',
        auth: 'api-key',
        baseUrl: 'https://api.moonshot.ai',
        apiKeyUrl: 'https://platform.kimi.ai/console/api-keys',
        catalogProviderId: 'moonshotai',
        endpoints: [
          anthropic('/anthropic', {
            extraEnv: KIMI_EXTRA_ENV,
            modelMapping: KIMI_API_MODELS,
          }),
          openaiChat('/v1', {
            modelMapping: KIMI_API_MODELS,
          }),
        ],
      },
    ],
  },
  {
    id: 'minimax',
    brand: 'minimax',
    name: 'MiniMax',
    description: 'MiniMax 编程套餐或 API — 海螺 AI 代码模型',
    plans: [
      {
        id: 'cn',
        name: '中国版',
        description: 'MiniMax 编程套餐或 API — 中国区，海螺 AI 代码模型',
        auth: 'api-key',
        baseUrl: 'https://api.minimax.cn',
        apiKeyUrl: 'https://platform.minimax.cn/user-center/basic-information/interface-key',
        catalogProviderId: 'minimax-cn',
        endpoints: [
          anthropic('/anthropic', {
            extraEnv: MINIMAX_EXTRA_ENV,
            modelMapping: MINIMAX_MODELS,
          }),
          openaiChat('/v1', {
            modelMapping: MINIMAX_MODELS,
          }),
        ],
      },
      {
        id: 'global',
        name: 'Global',
        description: 'MiniMax Coding Plan or API — Global endpoint for international users',
        auth: 'api-key',
        baseUrl: 'https://api.minimax.io',
        apiKeyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key',
        catalogProviderId: 'minimax',
        endpoints: [
          anthropic('/anthropic', {
            extraEnv: MINIMAX_EXTRA_ENV,
            modelMapping: MINIMAX_MODELS,
          }),
          openaiChat('/v1', {
            modelMapping: MINIMAX_MODELS,
          }),
        ],
      },
    ],
  },
  {
    id: 'volcengine',
    brand: 'volcengine',
    name: 'Volcengine Ark',
    description: '火山引擎方舟 — 聚合豆包、GLM、DeepSeek、Kimi 等多模型',
    catalogProviderId: 'volcengine',
    plans: [
      {
        id: 'agent',
        name: 'Agent Plan',
        description: '火山方舟 Agent Plan — 编程 + 多模态 + Harness 工具链，需专属 Agent Plan API Key',
        auth: 'api-key',
        baseUrl: 'https://ark.cn-beijing.volces.com',
        apiKeyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
        catalogProviderId: 'volcengine-agent-plan',
        endpoints: [
          anthropic('/api/plan', {
            extraEnv: { ...CODING_TIMEOUT, ...DISABLE_NONESSENTIAL, ...EMPTY_AUTH_TOKEN },
            modelMapping: ARK_CODE_MODELS,
          }),
          // Agent Plan OpenAI path — do not use /api/v3 (bypasses plan quota).
          openaiChat('/api/plan/v3', {
            modelMapping: ARK_CODE_MODELS,
          }),
        ],
      },
      {
        id: 'coding',
        name: 'Coding Plan',
        auth: 'api-key',
        baseUrl: 'https://ark.cn-beijing.volces.com',
        apiKeyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
        catalogProviderId: 'volcengine-coding-plan',
        endpoints: [
          anthropic('/api/coding', {
            extraEnv: { ...CODING_TIMEOUT, ...DISABLE_NONESSENTIAL, ...EMPTY_AUTH_TOKEN },
            modelMapping: ARK_CODE_MODELS,
          }),
          // Coding Plan OpenAI path — do not use /api/v3 (bypasses plan quota).
          openaiChat('/api/coding/v3', {
            modelMapping: ARK_CODE_MODELS,
          }),
        ],
      },
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://ark.cn-beijing.volces.com',
        apiKeyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
        catalogProviderId: 'volcengine',
        endpoints: [
          anthropic('/api/compatible', {
            extraEnv: { ...CODING_TIMEOUT, ...DISABLE_NONESSENTIAL, ...EMPTY_AUTH_TOKEN },
            modelMapping: DOUBAO_MODELS,
          }),
          openaiChat('/api/v3', {
            modelMapping: DOUBAO_MODELS,
          }),
          {
            id: 'ark-images',
            protocols: ['ark-images'],
          },
          {
            id: 'ark-video',
            protocols: ['ark-video'],
            models: SEEDANCE_MODELS,
          },
        ],
      },
    ],
  },
  {
    id: 'xiaomi',
    brand: 'xiaomimimo',
    name: 'Xiaomi MiMo',
    description: '小米 MiMo — 支持 Claude 协议',
    plans: [
      {
        id: 'token-plan',
        name: 'Token Plan',
        auth: 'api-key',
        baseUrl: 'https://token-plan-cn.xiaomimimo.com',
        apiKeyUrl: 'https://platform.xiaomimimo.com/#/console/api-keys',
        catalogProviderId: 'xiaomi-token-plan-cn',
        endpoints: [
          anthropic('/anthropic', {
            extraEnv: { ...EMPTY_AUTH_TOKEN },
            modelMapping: XIAOMI_MODELS,
          }),
        ],
      },
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://api.xiaomimimo.com',
        apiKeyUrl: 'https://platform.xiaomimimo.com/#/console/api-keys',
        catalogProviderId: 'xiaomi',
        endpoints: [
          anthropic('/anthropic', {
            extraEnv: { ...EMPTY_AUTH_TOKEN },
            modelMapping: XIAOMI_MODELS,
          }),
        ],
      },
    ],
  },
  {
    id: 'bailian',
    brand: 'bailian',
    name: 'Aliyun Bailian',
    description: '阿里云百炼 — 聚合通义千问、GLM、Kimi、MiniMax 等多模型',
    catalogProviderId: 'alibaba-cn',
    plans: [
      {
        id: 'coding',
        name: 'Coding Plan',
        auth: 'api-key',
        baseUrl: 'https://coding.dashscope.aliyuncs.com',
        apiKeyUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
        catalogProviderId: 'alibaba-coding-plan-cn',
        endpoints: [
          anthropic('/apps/anthropic', {
            extraEnv: { ...EMPTY_AUTH_TOKEN },
            modelMapping: BAILIAN_CODING_PLAN_MODELS,
          }),
          // Coding Plan OpenAI path — requires Coding Plan key (sk-sp-…), not pay-as-you-go sk-.
          openaiChat('/v1', {
            modelMapping: BAILIAN_CODING_PLAN_MODELS,
          }),
        ],
      },
      {
        id: 'token',
        name: 'Token Plan',
        auth: 'api-key',
        baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com',
        apiKeyUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
        catalogProviderId: 'alibaba-token-plan-cn',
        endpoints: [
          anthropic('/apps/anthropic', {
            // qwen3.8-flash's usable window as published in the Token Plan Claude Code guide.
            extraEnv: { ...EMPTY_AUTH_TOKEN, CLAUDE_CODE_MAX_CONTEXT_TOKENS: '983616' },
            modelMapping: BAILIAN_TOKEN_PLAN_MODELS,
          }),
          openaiChat('/compatible-mode/v1', {
            modelMapping: BAILIAN_TOKEN_PLAN_MODELS,
          }),
        ],
      },
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://dashscope.aliyuncs.com',
        apiKeyUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
        catalogProviderId: 'alibaba-cn',
        endpoints: [
          anthropic('/apps/anthropic', {
            extraEnv: { ...EMPTY_AUTH_TOKEN },
            modelMapping: BAILIAN_API_MODELS,
          }),
          openaiChat('/compatible-mode/v1', {
            modelMapping: BAILIAN_API_MODELS,
          }),
        ],
      },
    ],
  },
  {
    id: 'kat-coder',
    brand: 'kwaikat',
    name: 'KAT-Coder',
    description: 'KAT-Coder — 快手旗下 AI 编程模型（StreamLake 万擎）',
    plans: [
      {
        id: 'coding',
        name: 'Coding Plan',
        description: 'StreamLake Coding Plan — 订阅额度，固定 Claude Code 网关',
        auth: 'api-key',
        baseUrl: 'https://vanchin.streamlake.ai',
        apiKeyUrl: 'https://console.streamlake.ai/console/home/index',
        endpoints: [
          anthropic('/api/gateway/coding/kat-coder-pro-v2.5/claude-code-proxy', {
            extraEnv: { ...CODING_TIMEOUT, ...EMPTY_AUTH_TOKEN },
            modelMapping: KAT_CODER_MODELS,
          }),
          openaiChat('/api/gateway/coding/v1', {
            modelMapping: KAT_CODER_MODELS,
          }),
        ],
      },
      {
        id: 'api',
        name: 'API',
        description: 'StreamLake 按量计费 — 按实际 token 付费',
        auth: 'api-key',
        baseUrl: 'https://vanchin.streamlake.ai',
        apiKeyUrl: 'https://console.streamlake.ai/console/home/index',
        endpoints: [
          anthropic('/api/gateway/v1/endpoints/kat-coder-pro-v2.5/claude-code-proxy', {
            extraEnv: { ...CODING_TIMEOUT, ...EMPTY_AUTH_TOKEN },
            modelMapping: KAT_CODER_MODELS,
          }),
          openaiChat('/api/gateway/v1/endpoints', {
            modelMapping: KAT_CODER_MODELS,
          }),
        ],
      },
    ],
  },
  {
    id: 'longcat',
    brand: 'longcat',
    name: 'Longcat',
    description: 'Longcat — 长猫 AI 编程助手',
    catalogProviderId: 'longcat',
    plans: [
      {
        id: 'coding',
        name: 'Coding Plan',
        auth: 'api-key',
        baseUrl: 'https://api.longcat.chat',
        apiKeyUrl: 'https://longcat.chat/platform/api_keys',
        endpoints: [
          anthropic('/anthropic', {
            extraEnv: {
              ...EMPTY_AUTH_TOKEN,
              CLAUDE_CODE_MAX_OUTPUT_TOKENS: '131072',
              ...DISABLE_NONESSENTIAL,
            },
            modelMapping: {
              default: { id: 'LongCat-2.0', name: 'LongCat 2.0' },
              opus: { id: 'LongCat-2.0', name: 'LongCat 2.0' },
              sonnet: { id: 'LongCat-2.0', name: 'LongCat 2.0' },
              haiku: { id: 'LongCat-2.0', name: 'LongCat 2.0' },
            },
          }),
        ],
      },
    ],
  },

  // Direct / API-tier model providers
  {
    id: 'anthropic',
    brand: 'anthropic',
    name: 'Anthropic',
    description: 'Direct access to Claude models via the official Anthropic API',
    catalogProviderId: 'anthropic',
    plans: [
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://api.anthropic.com',
        apiKeyUrl: 'https://console.anthropic.com/settings/keys',
        endpoints: [anthropic('')],
      },
    ],
  },
  {
    id: 'deepseek',
    brand: 'deepseek',
    name: 'DeepSeek',
    description: 'DeepSeek — 深度求索，支持 Claude 协议兼容调用',
    catalogProviderId: 'deepseek',
    plans: [
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://api.deepseek.com',
        apiKeyUrl: 'https://platform.deepseek.com/api_keys',
        endpoints: [
          openaiChat('/v1'),
          anthropic('/anthropic', {
            extraEnv: {
              ...EMPTY_AUTH_TOKEN,
              ...DISABLE_NONESSENTIAL,
              CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
              CLAUDE_CODE_EFFORT_LEVEL: 'max',
            },
            modelMapping: {
              default: { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
              opus: { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
              sonnet: { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
              haiku: { id: 'deepseek-flash', name: 'DeepSeek Flash' },
              subagent: { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
            },
          }),
        ],
      },
    ],
  },
  {
    id: 'openrouter',
    brand: 'openrouter',
    name: 'OpenRouter',
    description: 'Unified API gateway — access Claude and 200+ models through a single key',
    catalogProviderId: 'openrouter',
    plans: [
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://openrouter.ai',
        apiKeyUrl: 'https://openrouter.ai/settings/keys',
        endpoints: [
          anthropic('/api'),
          openaiChat('/api/v1', {
            extraEnv: { OPENAI_BASE_URL: 'https://openrouter.ai/api/v1' },
          }),
        ],
      },
    ],
  },
  {
    id: 'modelscope',
    brand: 'modelscope',
    name: 'ModelScope',
    description: 'ModelScope 魔搭 — 阿里巴巴模型聚合平台',
    catalogProviderId: 'modelscope',
    plans: [
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://api-inference.modelscope.cn',
        apiKeyUrl: 'https://modelscope.cn/my/myaccesstoken',
        endpoints: [
          anthropic('', {
            extraEnv: { ...EMPTY_AUTH_TOKEN },
            modelMapping: {
              default: { id: 'ZhipuAI/GLM-5.2', name: 'GLM-5.2' },
              opus: { id: 'ZhipuAI/GLM-5.2', name: 'GLM-5.2' },
              sonnet: { id: 'ZhipuAI/GLM-5.2', name: 'GLM-5.2' },
              haiku: { id: 'ZhipuAI/GLM-5.2', name: 'GLM-5.2' },
            },
          }),
        ],
      },
    ],
  },
  {
    id: 'siliconflow',
    brand: 'siliconcloud',
    name: 'SiliconFlow',
    description: 'SiliconFlow 硅基流动 — AI 模型聚合推理平台',
    catalogProviderId: 'siliconflow-cn',
    plans: [
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://api.siliconflow.cn',
        apiKeyUrl: 'https://cloud.siliconflow.cn/account/ak',
        endpoints: [
          anthropic('', {
            extraEnv: { ...EMPTY_AUTH_TOKEN },
            modelMapping: {
              default: { id: 'Pro/MiniMaxAI/MiniMax-M2.7', name: 'MiniMax M2.7' },
              opus: { id: 'Pro/MiniMaxAI/MiniMax-M2.7', name: 'MiniMax M2.7' },
              sonnet: { id: 'Pro/MiniMaxAI/MiniMax-M2.7', name: 'MiniMax M2.7' },
              haiku: { id: 'Pro/MiniMaxAI/MiniMax-M2.7', name: 'MiniMax M2.7' },
            },
          }),
        ],
      },
    ],
  },
  {
    id: 'nvidia',
    brand: 'nvidia',
    name: 'Nvidia NIM',
    description: 'Nvidia NIM — 通过 NVIDIA 推理微服务访问 AI 模型',
    catalogProviderId: 'nvidia',
    plans: [
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://integrate.api.nvidia.com',
        apiKeyUrl: 'https://build.nvidia.com/settings/api-keys',
        endpoints: [
          openaiChat('/v1', {
            modelMapping: NVIDIA_MODELS,
            extraEnv: { [PROXY_TRANSFORMERS_ENV]: 'openai,reasoning' },
          }),
        ],
      },
    ],
  },

  // Cloud platforms
  {
    id: 'bedrock',
    brand: 'bedrock',
    name: 'AWS Bedrock',
    description: 'Amazon Bedrock — run Claude on AWS infrastructure with IAM authentication',
    catalogProviderId: 'amazon-bedrock',
    plans: [
      {
        id: 'aws',
        name: 'AWS',
        auth: 'api-key',
        baseUrl: 'https://bedrock-mantle.<your-region>.api.aws',
        endpoints: [
          anthropic('/anthropic', {
            extraEnv: {
              CLAUDE_CODE_USE_BEDROCK: '1'
            },
          }),
        ],
      },
    ],
  },
  {
    id: 'vertex',
    brand: 'vertexai',
    name: 'Google Vertex',
    description: 'Google Vertex AI — run Claude on GCP infrastructure with service account authentication',
    catalogProviderId: 'google-vertex-anthropic',
    plans: [
      {
        id: 'gcp',
        name: 'GCP',
        auth: 'gcp',
        baseUrl: '',
        endpoints: [
          anthropic('', {
            extraEnv: {
              CLAUDE_CODE_USE_VERTEX: '1',
              CLOUD_ML_REGION: 'global',
              ANTHROPIC_VERTEX_PROJECT_ID: '',
            },
          }),
        ],
      },
    ],
  },

  // Media (image) providers
  {
    id: 'openai',
    brand: 'openai',
    name: 'Platform',
    description: 'OpenAI Developer Platform',
    catalogProviderId: 'openai',
    plans: [
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: '',
        apiKeyUrl: 'https://platform.openai.com/api-keys',
        endpoints: [
          {
            id: 'openai',
            protocols: ['openai-responses', 'openai-images'],
          },
          {
            id: 'audio',
            protocols: ['openai-audio'],
            models: OPENAI_AUDIO_MODELS,
          },
          {
            id: 'sora',
            protocols: ['openai-video'],
            models: SORA_MODELS,
          },
          {
            id: 'decisions',
            protocols: ['openai-decisions'],
            models: OPENAI_DECISION_MODELS,
          },
        ],
      },
    ],
  },
  {
    id: 'gemini',
    brand: 'gemini',
    name: 'Google Gemini',
    description: 'Google Gemini image generation (Nano Banana), Veo video, and speech',
    catalogProviderId: 'google',
    plans: [
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: '',
        apiKeyUrl: 'https://aistudio.google.com/apikey',
        endpoints: [
          {
            id: 'generative',
            protocols: ['google-generative'],
          },
          {
            id: 'veo',
            protocols: ['google-video'],
            models: VEO_MODELS,
          },
          {
            id: 'speech',
            protocols: ['google-generative'],
            models: GEMINI_SPEECH_MODELS,
          },
          {
            id: 'decisions',
            protocols: ['google-decisions'],
            models: GEMINI_DECISION_MODELS,
          },
        ],
      },
    ],
  },
  {
    id: 'elevenlabs',
    brand: 'elevenlabs',
    name: 'ElevenLabs',
    description: 'ElevenLabs speech synthesis and transcription',
    plans: [
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://api.elevenlabs.io',
        apiKeyUrl: 'https://elevenlabs.io/app/settings/api-keys',
        endpoints: [
          {
            id: 'elevenlabs',
            protocols: ['elevenlabs-audio'],
            models: ELEVENLABS_MODELS,
          },
        ],
      },
    ],
  },
  {
    id: 'typesafe',
    brand: 'typesafe',
    name: 'TypeSafe',
    description: 'TypeSafe System One decision models (Jev)',
    plans: [
      {
        id: 'api',
        name: 'API',
        auth: 'api-key',
        baseUrl: 'https://api.typesafe.ai',
        endpoints: [
          {
            id: 'systemone',
            protocols: ['typesafe-systemone'],
            models: JEV_MODELS,
          },
        ],
      },
    ],
  },
]
