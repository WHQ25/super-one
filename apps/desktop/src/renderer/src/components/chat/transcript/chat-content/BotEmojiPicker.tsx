import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { motion } from 'motion/react'
import { Search } from 'lucide-react'

interface EmojiEntry {
  emoji: string
  keywords: string
}

const EMOJI_CATALOG: EmojiEntry[] = [
  { emoji: '👍', keywords: 'thumbs up good ok like 满意 赞' },
  { emoji: '❤️', keywords: 'heart love great 喜欢 爱心' },
  { emoji: '🎉', keywords: 'party tada celebrate perfect 完美 庆祝' },
  { emoji: '😕', keywords: 'confused slightly off 偏差 疑惑' },
  { emoji: '👎', keywords: 'thumbs down bad unsatisfied 不满意 踩' },
  { emoji: '❌', keywords: 'cross wrong error 不对 错误' },
  { emoji: '😀', keywords: 'grinning smile happy 开心 笑' },
  { emoji: '😄', keywords: 'laugh happy smile 大笑' },
  { emoji: '😁', keywords: 'grin beam happy 露齿笑' },
  { emoji: '🥹', keywords: 'touched emotional 感动' },
  { emoji: '😊', keywords: 'blush warm smile 微笑' },
  { emoji: '😉', keywords: 'wink playful 眨眼' },
  { emoji: '😍', keywords: 'heart eyes love 花痴 喜欢' },
  { emoji: '🤩', keywords: 'star struck amazed 惊艳 星星眼' },
  { emoji: '🥳', keywords: 'party celebrate 派对 庆祝' },
  { emoji: '😎', keywords: 'cool sunglasses 酷' },
  { emoji: '🤓', keywords: 'nerd geek 学霸 极客' },
  { emoji: '🧐', keywords: 'monocle inspect 仔细 审视' },
  { emoji: '🤔', keywords: 'thinking curious 思考 疑问' },
  { emoji: '🤨', keywords: 'raised eyebrow skeptical 怀疑' },
  { emoji: '😐', keywords: 'neutral meh 一般 无语' },
  { emoji: '😶', keywords: 'silent speechless 沉默' },
  { emoji: '🙄', keywords: 'eye roll annoyed 白眼' },
  { emoji: '😬', keywords: 'grimace awkward 尴尬' },
  { emoji: '😮', keywords: 'surprised wow 惊讶' },
  { emoji: '😲', keywords: 'astonished shocked 震惊' },
  { emoji: '🤯', keywords: 'mind blown shocked 震撼 炸裂' },
  { emoji: '😴', keywords: 'sleepy tired 困 睡觉' },
  { emoji: '😅', keywords: 'sweat smile nervous 擦汗 苦笑' },
  { emoji: '😂', keywords: 'joy tears laugh 笑哭' },
  { emoji: '🤣', keywords: 'rofl laugh 笑死' },
  { emoji: '😭', keywords: 'crying sad 大哭 难过' },
  { emoji: '😢', keywords: 'cry tear sad 哭 伤心' },
  { emoji: '😤', keywords: 'huff frustrated 生气 哼' },
  { emoji: '😡', keywords: 'angry mad 愤怒 生气' },
  { emoji: '🤬', keywords: 'cursing furious 暴怒' },
  { emoji: '🫠', keywords: 'melting awkward 融化 无奈' },
  { emoji: '🫡', keywords: 'salute respect 敬礼 收到' },
  { emoji: '🤝', keywords: 'handshake deal agree 握手 同意' },
  { emoji: '👏', keywords: 'clap applause bravo 鼓掌 棒' },
  { emoji: '🙏', keywords: 'pray thanks please 感谢 拜托' },
  { emoji: '🙌', keywords: 'raise hands hooray 万岁 举手' },
  { emoji: '👌', keywords: 'ok fine 没问题' },
  { emoji: '✌️', keywords: 'peace victory 耶 胜利' },
  { emoji: '🤞', keywords: 'fingers crossed luck 好运 祈祷' },
  { emoji: '💪', keywords: 'muscle strong power 加油 强' },
  { emoji: '🫶', keywords: 'heart hands love 比心' },
  { emoji: '👀', keywords: 'eyes looking watching 关注 在看' },
  { emoji: '🧠', keywords: 'brain smart idea 聪明 脑子' },
  { emoji: '💡', keywords: 'idea bulb insight 灵感 主意' },
  { emoji: '🔥', keywords: 'fire lit hot 火 厉害' },
  { emoji: '✨', keywords: 'sparkles magic clean 闪亮 漂亮' },
  { emoji: '⚡', keywords: 'lightning fast quick 快 闪电' },
  { emoji: '🚀', keywords: 'rocket launch ship 起飞 发布' },
  { emoji: '🎯', keywords: 'target bullseye accurate 精准 目标' },
  { emoji: '✅', keywords: 'check done pass 完成 通过' },
  { emoji: '⚠️', keywords: 'warning caution alert 警告 注意' },
  { emoji: '🐛', keywords: 'bug issue defect 虫子 缺陷' },
  { emoji: '🛠️', keywords: 'tools fix build 工具 修复' },
  { emoji: '📌', keywords: 'pin note remember 置顶 标记' },
  { emoji: '📝', keywords: 'memo note write 记录 笔记' },
  { emoji: '🔍', keywords: 'search inspect find 搜索 检查' },
  { emoji: '💎', keywords: 'gem valuable quality 宝石 精品' },
  { emoji: '🏆', keywords: 'trophy winner best 奖杯 最佳' },
  { emoji: '🥇', keywords: 'gold medal first 第一' },
  { emoji: '💯', keywords: '100 hundred perfect 满分' },
  { emoji: '🎵', keywords: 'music note 音乐' },
  { emoji: '☕', keywords: 'coffee break 咖啡' },
  { emoji: '🍵', keywords: 'tea relax 茶' },
  { emoji: '🍺', keywords: 'beer cheers 干杯' },
  { emoji: '🍕', keywords: 'pizza food 披萨' },
  { emoji: '🌈', keywords: 'rainbow 彩虹' },
  { emoji: '🌟', keywords: 'star favorite 星星' },
  { emoji: '🌙', keywords: 'moon night 月亮 晚安' },
  { emoji: '☀️', keywords: 'sun morning 太阳 早安' },
  { emoji: '🤖', keywords: 'robot bot ai 机器人' },
  { emoji: '🐱', keywords: 'cat cute 猫' },
  { emoji: '🐶', keywords: 'dog cute 狗' },
  { emoji: '🦊', keywords: 'fox clever 狐狸' },
  { emoji: '🦉', keywords: 'owl wise 猫头鹰' },
  { emoji: '🐸', keywords: 'frog 青蛙' },
  { emoji: '🦄', keywords: 'unicorn 独角兽' },
]

export function BotEmojiPicker({
  onSelect,
  activeEmoji,
}: {
  onSelect: (emoji: string) => void
  activeEmoji?: string | null
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return EMOJI_CATALOG
    return EMOJI_CATALOG.filter(
      (item) => item.emoji.includes(q) || item.keywords.toLowerCase().includes(q),
    )
  }, [query])

  return (
    <motion.div
      data-bot-emoji-picker=""
      initial={{ opacity: 0, scale: 0.92, y: -4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.92, y: -4 }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      onClick={(e) => e.stopPropagation()}
      className="w-60 rounded-xl border border-border/80 bg-popover/98 p-2 shadow-lg backdrop-blur-md"
    >
      <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-border/60 bg-background/70 px-2 py-1">
        <Search className="size-3 shrink-0 text-muted-foreground" />
        <input
          type="text"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('bots.chat.searchEmojis')}
          className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/70"
        />
      </div>
      {filtered.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">{t('bots.chat.noEmojis')}</p>
      ) : (
        <div className="grid max-h-44 grid-cols-7 gap-0.5 overflow-y-auto pr-0.5">
          {filtered.map((item) => (
            <button
              key={item.emoji}
              type="button"
              onClick={() => onSelect(item.emoji)}
              className={`flex size-7 cursor-pointer items-center justify-center rounded-md text-base leading-none transition-transform hover:scale-120 hover:bg-muted ${
                activeEmoji === item.emoji ? 'bg-primary/15 ring-1 ring-primary/40' : ''
              }`}
            >
              {item.emoji}
            </button>
          ))}
        </div>
      )}
    </motion.div>
  )
}
