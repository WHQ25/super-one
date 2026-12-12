import { useEffect, useRef, useState, type ComponentRef } from 'react'
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { X } from 'lucide-react-native'
import type { StickySwatch } from '@superone/ui/lib/annotations/sticky-palette'
import { useMobileLocale } from '../i18n/context'
import { useMobileTheme } from '../theme/context'

/** The note being written: a new comment on `quote`, or the saved comment `id`. */
export interface CommentNote {
  id?: string
  quote: string
  text: string
}

/** Hand-placed skew, as the desktop note leans. */
const ROTATE = '1.1deg'

/**
 * The desktop's Post-it (`StickyNoteEditor`), floating over the page: the
 * same paper and pen colors as the comment's pin and chip, the passage it is
 * about in one line above it (the selection is gone once the menu is tapped).
 * As on the desktop, leaving the note saves it — a tap outside here — and an
 * empty note is not kept; the corner X cancels a new note or deletes a saved
 * one, and Back drops the edit as Escape does.
 */
export function CommentNoteEditor({ note, swatch, onSave, onDelete, onDismiss }: {
  note: CommentNote
  swatch: StickySwatch
  onSave: (text: string) => void
  onDelete: () => void
  /** Closed without a change. */
  onDismiss: () => void
}) {
  const { tokens: { scheme } } = useMobileTheme()
  const { t } = useMobileLocale()
  const { width } = useWindowDimensions()
  const [text, setText] = useState(note.text)
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null)
  const focusInput = () => { inputRef.current?.focus() }
  useEffect(() => {
    const timer = setTimeout(focusInput, 80)
    return () => clearTimeout(timer)
  }, [])
  const saved = note.id !== undefined
  const commit = () => {
    const trimmed = text.trim()
    if (trimmed) onSave(trimmed)
    else if (saved) onDelete()
    else onDismiss()
  }
  const paper = swatch.paper
  return (
    <Modal transparent visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onDismiss} onShow={focusInput}
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}>
      <Pressable testID="comment-note-scrim" accessibilityRole="button" accessibilityLabel={t('Save')} onPress={commit}
        style={[StyleSheet.absoluteFill, styles.scrim]} />
      <KeyboardAvoidingView pointerEvents="box-none" behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.center}>
        <View pointerEvents="box-none" accessibilityViewIsModal onAccessibilityEscape={onDismiss} style={{ width: Math.min(280, width - 64) }}>
          <View style={[styles.sheet, { backgroundColor: paper.base, transform: [{ rotate: ROTATE }] }]}>
            <Svg style={StyleSheet.absoluteFill} preserveAspectRatio="none" viewBox="0 0 100 100">
              <Defs>
                <LinearGradient id="body" x1="0" y1="0" x2="0.05" y2="1">
                  <Stop offset="0" stopColor={paper.top} />
                  <Stop offset="0.34" stopColor={paper.base} />
                  <Stop offset="0.74" stopColor={paper.base} />
                  <Stop offset="1" stopColor={paper.deep} />
                </LinearGradient>
                {/* satin sheen over the adhesive strip along the top */}
                <LinearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0" stopColor="#ffffff" stopOpacity={0.26} />
                  <Stop offset="0.09" stopColor="#ffffff" stopOpacity={0.05} />
                  <Stop offset="0.22" stopColor="#ffffff" stopOpacity={0} />
                </LinearGradient>
              </Defs>
              <Rect width="100" height="100" fill="url(#body)" />
              <Rect width="100" height="100" fill="url(#sheen)" />
            </Svg>
            {/* 1px lit lip = the paper's own thickness at the free edge; the dark theme dims the sheet a touch */}
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderBottomWidth: 1, borderBottomColor: paper.back }, scheme === 'dark' && styles.dim]} />
            <Pressable testID="comment-note-dismiss" accessibilityRole="button" accessibilityLabel={t(saved ? 'Delete Comment' : 'Cancel')}
              onPress={saved ? onDelete : onDismiss} hitSlop={10} style={styles.dismiss}>
              <X size={15} strokeWidth={2.25} color={swatch.text} style={{ opacity: 0.4 }} />
            </Pressable>
            <TextInput ref={inputRef} testID="comment-note-input" accessibilityLabel={t('Comment')} placeholder={t('Add a comment…')}
              placeholderTextColor={swatch.textMuted} multiline autoFocus value={text} onChangeText={setText}
              selectionColor={swatch.text} style={[styles.input, { color: swatch.text }]} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  scrim: { backgroundColor: 'rgba(0,0,0,0.5)' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  sheet: {
    minHeight: 200,
    // The sheet leans off the wall toward the bottom: the cast shadow sits low and soft.
    shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 10, shadowOffset: { width: 0, height: 6 }, elevation: 10,
  },
  dim: { backgroundColor: 'rgba(0,0,0,0.07)' },
  dismiss: { position: 'absolute', right: 6, top: 4, zIndex: 1, width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  input: { minHeight: 200, paddingTop: 26, paddingHorizontal: 16, paddingBottom: 20, fontSize: 14, lineHeight: 22, textAlignVertical: 'top' },
})
