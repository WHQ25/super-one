import { useState, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, TextInput, View, type TextInputProps } from 'react-native'
import { Text } from '../ui/text'
import { Check, CheckCircle2, ChevronLeft, Circle, Square, SquareCheck, X, type LucideIcon } from 'lucide-react-native'
import { useMobileTheme } from '../theme/context'
import { usePromptStyles } from './styles'
import { useMobileLocale } from '../i18n/context'

export function PromptInput(props: TextInputProps) {
  const styles = usePromptStyles()
  const { tokens } = useMobileTheme()
  const { t } = useMobileLocale()
  const [focused, setFocused] = useState(false)
  return <TextInput {...props} accessibilityLabel={typeof props.accessibilityLabel === 'string' ? t(props.accessibilityLabel) : props.accessibilityLabel}
    placeholder={typeof props.placeholder === 'string' ? t(props.placeholder) : props.placeholder}
    placeholderTextColor={tokens.colors.mutedForeground} selectionColor={tokens.colors.primary} onFocus={(event) => { setFocused(true); props.onFocus?.(event) }} onBlur={(event) => { setFocused(false); props.onBlur?.(event) }} style={[styles.input, props.multiline && styles.multiline, focused && styles.focusedInput, props.style]} />
}

export function PromptChoice({ label, description, selected, onPress, multi = false }: {
  label: string; description?: string; selected: boolean; onPress: () => void; multi?: boolean
}) {
  const styles = usePromptStyles()
  const { tokens } = useMobileTheme()
  const Icon = multi ? selected ? SquareCheck : Square : selected ? CheckCircle2 : Circle
  return <Pressable testID={`prompt-option-${label}`} accessibilityRole={multi ? 'checkbox' : 'radio'} accessibilityState={{ checked: selected }} onPress={onPress} style={({ pressed }) => [styles.choice, selected && styles.selectedChoice, pressed && styles.pressed]}>
    <Icon size={16} color={selected ? tokens.colors.primary : tokens.colors.mutedForeground} style={styles.choiceIcon} />
    <View style={styles.grow}><Text style={styles.body}>{label}</Text>{description ? <Text style={styles.meta}>{description}</Text> : null}</View>
  </Pressable>
}

export function PromptPill({ label, selected, onPress, multi = false }: { label: string; selected: boolean; onPress: () => void; multi?: boolean }) {
  const styles = usePromptStyles()
  return <Pressable testID={`prompt-option-${label}`} accessibilityRole={multi ? 'checkbox' : 'radio'} accessibilityState={{ checked: selected }} onPress={onPress} style={({ pressed }) => [styles.pill, selected && styles.selectedPill, pressed && styles.pressed]}>
    <Text style={[styles.pillText, selected && styles.selectedPillText]}>{label}</Text>
  </Pressable>
}

/**
 * `decision` is the desktop's approve / reject pair — success green against
 * destructive red, whatever the prompt is confirming. `submit` is for a form
 * whose primary action is not a verdict (answer a question, create a folder):
 * brand fill beside a neutral cancel, as the desktop draws those.
 */
export type PromptActionsTone = 'decision' | 'submit'

export function PromptActions({ onApprove, onReject, onBack, approveLabel, rejectLabel, disabled, rejectDisabled, pending = null, tone = 'decision', feedback, children }: {
  onApprove: () => void; onReject: () => void; approveLabel: string; rejectLabel: string
  /** A stepped prompt's way back, first in the action row; omit on the first step. */
  onBack?: () => void
  disabled?: boolean; tone?: PromptActionsTone
  rejectDisabled?: boolean
  /**
   * The answer in flight: both actions disable and that one reads `Submitting…`,
   * or `Sending…` for a rejection carrying the user's typed feedback.
   */
  pending?: 'approve' | 'reject' | null
  feedback?: { value: string; onChange: (text: string) => void; placeholder?: string }
  children?: ReactNode
}) {
  const styles = usePromptStyles()
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  return <View style={styles.footer}>
    {feedback ? <PromptInput testID="prompt-feedback" accessibilityLabel={feedback.placeholder ?? t('Optional feedback')} placeholder={feedback.placeholder ?? t('Optional feedback')} value={feedback.value} onChangeText={feedback.onChange} returnKeyType="send" onSubmitEditing={onReject} /> : null}
    {children}
    <View style={styles.row}>
      {onBack ? <Pressable testID="prompt-back" accessibilityRole="button" accessibilityLabel={t('Back')} onPress={onBack}
        style={({ pressed }) => [styles.action, { flex: 0, width: 44, paddingHorizontal: 0, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background }, pressed && styles.pressed]}>
        <ChevronLeft size={18} color={colors.mutedForeground} />
      </Pressable> : null}
      <Action testID="prompt-approve" label={t(pending === 'approve' ? 'Submitting…' : approveLabel)} icon={Check} busy={pending === 'approve'} onPress={onApprove} disabled={disabled || pending != null} tone={tone === 'decision' ? 'approve' : 'primary'} />
      <Action testID="prompt-reject" label={t(pending === 'reject' ? feedback?.value.trim() ? 'Sending…' : 'Submitting…' : rejectLabel)} icon={X} busy={pending === 'reject'} onPress={onReject} disabled={rejectDisabled || pending != null} tone={tone === 'decision' ? 'reject' : 'neutral'} />
    </View>
  </View>
}

function Action({ testID, label, icon: Icon, onPress, disabled, busy = false, tone }: { testID: string; label: string; icon: LucideIcon; onPress: () => void; disabled?: boolean; busy?: boolean; tone: 'approve' | 'reject' | 'primary' | 'neutral' }) {
  const styles = usePromptStyles()
  const { tokens: { colors } } = useMobileTheme()
  const fill = {
    approve: [colors.success, colors.successForeground],
    reject: [colors.destructive, colors.destructiveForeground],
    primary: [colors.primary, colors.primaryForeground],
    neutral: [colors.background, colors.mutedForeground],
  }[tone]
  const [backgroundColor, color] = fill
  // A sending action stays at full strength: it is the one the user chose.
  return <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ disabled, busy }} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.action, { backgroundColor, borderWidth: tone === 'neutral' ? 1 : 0, borderColor: colors.border }, disabled && !busy && styles.disabled, pressed && styles.pressed]}>
    {busy ? <ActivityIndicator size="small" color={color} /> : <Icon size={14} color={color} />}<Text style={[styles.actionText, { color }]}>{label}</Text>
  </Pressable>
}
