import type { ReactNode } from 'react'
import { Globe } from 'lucide-react'
import AnthropicMono from '@lobehub/icons/es/Anthropic/components/Mono'
import AnthropicText from '@lobehub/icons/es/Anthropic/components/Text'
import AntigravityColor from '@lobehub/icons/es/Antigravity/components/Color'
import AntigravityMono from '@lobehub/icons/es/Antigravity/components/Mono'
import AntigravityText from '@lobehub/icons/es/Antigravity/components/Text'
import ClaudeColor from '@lobehub/icons/es/Claude/components/Color'
import ClaudeMono from '@lobehub/icons/es/Claude/components/Mono'
import ClaudeText from '@lobehub/icons/es/Claude/components/Text'
import CursorMono from '@lobehub/icons/es/Cursor/components/Mono'
import CursorText from '@lobehub/icons/es/Cursor/components/Text'
import OpenRouterMono from '@lobehub/icons/es/OpenRouter/components/Mono'
import OpenRouterText from '@lobehub/icons/es/OpenRouter/components/Text'
import ZhipuColor from '@lobehub/icons/es/Zhipu/components/Color'
import ZhipuMono from '@lobehub/icons/es/Zhipu/components/Mono'
import ZhipuText from '@lobehub/icons/es/Zhipu/components/Text'
import ZAIMono from '@lobehub/icons/es/ZAI/components/Mono'
import ZAIText from '@lobehub/icons/es/ZAI/components/Text'
import KimiColor from '@lobehub/icons/es/Kimi/components/Color'
import KimiMono from '@lobehub/icons/es/Kimi/components/Mono'
import KimiText from '@lobehub/icons/es/Kimi/components/Text'
import MoonshotMono from '@lobehub/icons/es/Moonshot/components/Mono'
import MoonshotText from '@lobehub/icons/es/Moonshot/components/Text'
import MinimaxColor from '@lobehub/icons/es/Minimax/components/Color'
import MinimaxMono from '@lobehub/icons/es/Minimax/components/Mono'
import MinimaxText from '@lobehub/icons/es/Minimax/components/Text'
import VolcengineColor from '@lobehub/icons/es/Volcengine/components/Color'
import VolcengineMono from '@lobehub/icons/es/Volcengine/components/Mono'
import VolcengineText from '@lobehub/icons/es/Volcengine/components/Text'
import BailianColor from '@lobehub/icons/es/Bailian/components/Color'
import BailianMono from '@lobehub/icons/es/Bailian/components/Mono'
import BailianText from '@lobehub/icons/es/Bailian/components/Text'
import BedrockColor from '@lobehub/icons/es/Bedrock/components/Color'
import BedrockMono from '@lobehub/icons/es/Bedrock/components/Mono'
import BedrockText from '@lobehub/icons/es/Bedrock/components/Text'
import GoogleBrand from '@lobehub/icons/es/Google/components/BrandMono'
import GoogleColor from '@lobehub/icons/es/Google/components/Color'
import GoogleMono from '@lobehub/icons/es/Google/components/Mono'
import GeminiColor from '@lobehub/icons/es/Gemini/components/Color'
import GeminiMono from '@lobehub/icons/es/Gemini/components/Mono'
import GeminiText from '@lobehub/icons/es/Gemini/components/Text'
import VertexAIColor from '@lobehub/icons/es/VertexAI/components/Color'
import VertexAIMono from '@lobehub/icons/es/VertexAI/components/Mono'
import VertexAIText from '@lobehub/icons/es/VertexAI/components/Text'
import DeepSeekColor from '@lobehub/icons/es/DeepSeek/components/Color'
import DeepSeekMono from '@lobehub/icons/es/DeepSeek/components/Mono'
import DeepSeekText from '@lobehub/icons/es/DeepSeek/components/Text'
import KwaiKATMono from '@lobehub/icons/es/KwaiKAT/components/Mono'
import KwaiKATText from '@lobehub/icons/es/KwaiKAT/components/Text'
import LongCatColor from '@lobehub/icons/es/LongCat/components/Color'
import LongCatMono from '@lobehub/icons/es/LongCat/components/Mono'
import LongCatText from '@lobehub/icons/es/LongCat/components/Text'
import ModelScopeColor from '@lobehub/icons/es/ModelScope/components/Color'
import ModelScopeMono from '@lobehub/icons/es/ModelScope/components/Mono'
import ModelScopeText from '@lobehub/icons/es/ModelScope/components/Text'
import NvidiaColor from '@lobehub/icons/es/Nvidia/components/Color'
import NvidiaMono from '@lobehub/icons/es/Nvidia/components/Mono'
import NvidiaText from '@lobehub/icons/es/Nvidia/components/Text'
import SiliconCloudColor from '@lobehub/icons/es/SiliconCloud/components/Color'
import SiliconCloudMono from '@lobehub/icons/es/SiliconCloud/components/Mono'
import SiliconCloudText from '@lobehub/icons/es/SiliconCloud/components/Text'
import XiaomiMiMoMono from '@lobehub/icons/es/XiaomiMiMo/components/Mono'
import XiaomiMiMoText from '@lobehub/icons/es/XiaomiMiMo/components/Text'
import OpenAIMono from '@lobehub/icons/es/OpenAI/components/Mono'
import OpenAIText from '@lobehub/icons/es/OpenAI/components/Text'
import GrokMono from '@lobehub/icons/es/Grok/components/Mono'
import GrokText from '@lobehub/icons/es/Grok/components/Text'
import ElevenLabsMono from '@lobehub/icons/es/ElevenLabs/components/Mono'
import ElevenLabsText from '@lobehub/icons/es/ElevenLabs/components/Text'
import type { IconType } from '@lobehub/icons'
import { TightCombine } from './TightCombine'

interface BrandEntry {
  Mono: IconType
  Color?: IconType
  Text?: IconType
  extraLabel?: string
  /** Color mark is white-on-transparent (Avatar-only). Use Mono so it follows the theme. */
  combineMono?: true
}

const BRANDS: Record<string, BrandEntry> = {
  anthropic: { Mono: AnthropicMono, Text: AnthropicText },
  claude: { Mono: ClaudeMono, Color: ClaudeColor, Text: ClaudeText },
  openrouter: { Mono: OpenRouterMono, Text: OpenRouterText },
  zhipu: { Mono: ZhipuMono, Color: ZhipuColor, Text: ZhipuText },
  zai: { Mono: ZAIMono, Text: ZAIText },
  kimi: { Mono: KimiMono, Color: KimiColor, Text: KimiText, combineMono: true },
  moonshot: { Mono: MoonshotMono, Text: MoonshotText },
  minimax: { Mono: MinimaxMono, Color: MinimaxColor, Text: MinimaxText },
  volcengine: { Mono: VolcengineMono, Color: VolcengineColor, Text: VolcengineText },
  bailian: { Mono: BailianMono, Color: BailianColor, Text: BailianText },
  bedrock: { Mono: BedrockMono, Color: BedrockColor, Text: BedrockText },
  google: { Mono: GoogleMono, Color: GoogleColor, Text: GoogleBrand },
  gemini: { Mono: GeminiMono, Color: GeminiColor, Text: GeminiText },
  vertexai: { Mono: VertexAIMono, Color: VertexAIColor, Text: VertexAIText },
  deepseek: { Mono: DeepSeekMono, Color: DeepSeekColor, Text: DeepSeekText },
  kwaikat: { Mono: KwaiKATMono, Text: KwaiKATText },
  longcat: { Mono: LongCatMono, Color: LongCatColor, Text: LongCatText },
  modelscope: { Mono: ModelScopeMono, Color: ModelScopeColor, Text: ModelScopeText },
  nvidia: { Mono: NvidiaMono, Color: NvidiaColor, Text: NvidiaText },
  siliconcloud: { Mono: SiliconCloudMono, Color: SiliconCloudColor, Text: SiliconCloudText },
  xiaomimimo: { Mono: XiaomiMiMoMono, Text: XiaomiMiMoText },
  openai: { Mono: OpenAIMono, Text: OpenAIText },
  chatgpt: { Mono: OpenAIMono, extraLabel: 'ChatGPT' },
  cursor: { Mono: CursorMono, Text: CursorText },
  grok: { Mono: GrokMono, Text: GrokText },
  antigravity: { Mono: AntigravityMono, Color: AntigravityColor, Text: AntigravityText },
  // No Color mark. Mono is the two bars and follows the theme.
  elevenlabs: { Mono: ElevenLabsMono, Text: ElevenLabsText },
}

/** Every brand this component can draw. Consumed by the native brand generator. */
export const PROVIDER_BRAND_KEYS: readonly string[] = Object.freeze(Object.keys(BRANDS))

/**
 * The marks `ProviderLabel` would combine for a brand, resolved by the same
 * rules it uses. Exists so the native brand generator draws exactly what the
 * desktop draws instead of re-deriving Color/Mono/combineMono itself.
 */
export function providerBrandMarks(brandKey: string): { Icon: IconType; Text?: IconType; extraLabel?: string } | null {
  const brand = BRANDS[brandKey]
  if (!brand) return null
  const Icon = brand.combineMono ? brand.Mono : brand.Color ?? brand.Mono
  return { Icon, ...(brand.Text ? { Text: brand.Text } : {}), ...(brand.extraLabel ? { extraLabel: brand.extraLabel } : {}) }
}

/** models.dev provider ids that don't match a `BRANDS` key 1:1. */
const CATALOG_PROVIDER_BRAND: Record<string, string> = {
  zhipuai: 'zhipu',
  'zhipuai-coding-plan': 'zhipu',
  moonshotai: 'moonshot',
  'moonshotai-cn': 'kimi',
  alibaba: 'bailian',
  'alibaba-cn': 'bailian',
  'amazon-bedrock': 'bedrock',
  siliconflow: 'siliconcloud',
  xiaomi: 'xiaomimimo',
}

/** Map a models.dev `providerId` onto a `ProviderLabel` brand key, if we have an icon for it. */
export function brandKeyForCatalogProvider(providerId?: string | null): string | undefined {
  if (!providerId) return undefined
  if (BRANDS[providerId]) return providerId
  const mapped = CATALOG_PROVIDER_BRAND[providerId]
  return mapped && BRANDS[mapped] ? mapped : undefined
}

function SiteGlyph({ src, size }: { src?: string | null; size: number }) {
  if (src) {
    return <img src={src} alt="" className="shrink-0 rounded-sm object-contain" style={{ width: size, height: size }} />
  }
  return <Globe className="shrink-0 text-muted-foreground" style={{ width: size, height: size }} />
}

export function ProviderLabel({
  brandKey,
  fallback,
  size = 44,
  iconOnly = false,
  compactFallback = false,
  icon,
}: {
  brandKey?: string | null
  fallback?: string
  size?: number
  iconOnly?: boolean
  combine?: boolean
  compactFallback?: boolean
  icon?: string | null
}): ReactNode {
  const brand = brandKey ? BRANDS[brandKey] : null
  if (brand) {
    const IconComp = brand.Color ?? brand.Mono
    if (iconOnly) {
      return <IconComp size={size} />
    }
    const Mark = brand.combineMono ? brand.Mono : IconComp
    if (brand.extraLabel) {
      return <TightCombine Icon={Mark} extra={brand.extraLabel} size={size} />
    }
    if (brand.Text) {
      return <TightCombine Icon={Mark} Text={brand.Text} size={size} />
    }
    return <IconComp size={size} />
  }
  if (iconOnly) {
    return <SiteGlyph src={icon} size={size} />
  }
  if (compactFallback) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <SiteGlyph src={icon} size={size} />
        <span className="truncate leading-none" style={{ fontSize: size * 0.75 }}>{fallback}</span>
      </span>
    )
  }
  return (
    <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
      <SiteGlyph src={icon} size={size} />
      <span className="truncate">{fallback}</span>
    </span>
  )
}
