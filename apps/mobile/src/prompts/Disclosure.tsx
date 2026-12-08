import { useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { RotatingChevron } from '../ui/rotating-chevron'
import { Text } from '../ui/text'
import { useMobileTheme } from '../theme/context'
import { useMobileLocale } from '../i18n/context'
import { usePromptStyles } from './styles'

export function Disclosure({ title, children, initiallyOpen = false }: { title: string; children: ReactNode; initiallyOpen?: boolean }) {
  const [expanded, setExpanded] = useState(initiallyOpen)
  const styles = usePromptStyles()
  const { tokens } = useMobileTheme()
  const { t } = useMobileLocale()
  return <View style={styles.card}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} style={[styles.row, { minHeight: 30 }]}><Text style={[styles.meta, styles.grow]}>{t(title)}</Text><RotatingChevron open={expanded} icon={ChevronRight} degrees={90} color={tokens.colors.mutedForeground} /></Pressable>
    {expanded ? children : null}
  </View>
}
