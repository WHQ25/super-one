import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowLeft, Check, CircleAlert, FileDown, FolderDown, ImageDown, MoreHorizontal, Share2, X } from 'lucide-react-native'
import { ActivityIndicator, Animated, Modal, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { HostInbound } from '@superone/chat-view'
import { isMarkdownFileName } from '@superone/shared/file-preview'
import {
  describeSaveOutcome,
  FILE_PREVIEW_TEXT,
  filePreviewMenu,
  formatFileSize,
  previewChromeIconName,
  previewLocalSource,
  type FilePreviewState,
} from '../file-preview-state'
import type { ImageGenerationPorts } from '../image-generation-ports'
import type { MediaPorts } from '../media-ports'
import { useMobileLocale } from '../i18n/context'
import type { MarkdownDocumentPorts } from '../markdown-document-requests'
import { useMobileTheme } from '../theme/context'
import { AnchoredMenu, MenuRow, useMenuAnchor } from './anchored-menu'
import { EdgeSwipeArea } from './edge-swipe'
import { FileTypeIcon } from './file-icon'
import { IconButton } from './icon-button'
import { CodeDocumentView, MarkdownDocumentView } from './markdown-document'
import { MenuHost } from './menu-host'
import { Button } from './primitives'
import { Text } from './text'
import { useFade } from './use-fade'
import { VideoPlayerView } from './video-player'
import { WindowStatusBar } from './window-status-bar'
import { ZoomableImage } from './zoomable-image'
import { ZoomableMermaid } from './zoomable-mermaid'
import { ZoomableModel } from './zoomable-model'
import { PdfPages } from './pdf-pages'

export type FilePreviewModalProps = {
  /** What to show; `null` keeps the modal closed. */
  state: FilePreviewState | null
  /**
   * Pages under `state`, oldest first. Text documents among them stay
   * mounted behind it, so back lands on the same scroll position without a reload.
   */
  covered?: readonly FilePreviewState[]
  ports: MediaPorts
  /** Back: to the page this one was opened from (a Markdown file's diagram or link), else closed. */
  onDismiss: () => void
  /** Approve a relay transfer the page is waiting on. */
  onStartTransfer: () => void
  onRetry: () => void
  /** Host access for a generated image's info panel; without it the panel shows ids and file names. */
  generationPorts?: ImageGenerationPorts
  /** Host access for a document's images, links, diagrams and selection menu; without it they stay inert. */
  documentPorts?: MarkdownDocumentPorts
  comments?: HostInbound
  /**
   * A sheet opened over the preview, such as a comment note. The preview is a
   * native Modal, its own window, so a sheet behind it would never show.
   */
  overlay?: ReactNode
}

const FEEDBACK_MS = 1000

type PreviewFeedback = {
  message: string
  tone: 'info' | 'error'
  offerSettings?: boolean
}

/**
 * The one fullscreen surface every picture, mermaid diagram, and file on the
 * phone opens into — a tap on a transcript image, a mermaid expand, a file
 * chip, or a row in the Files browser.
 *
 * The body follows `state.kind`: a zoomable picture, a playing clip, a
 * mermaid diagram, a code listing or a Markdown document, a transfer card while bytes are
 * still on the desktop, or the loading and error states around them. The chrome is the
 * same throughout — back, the file-type icon and name (the same Symbols
 * artwork a file chip uses), and a menu with the only two things worth doing
 * with a file on a phone: keep a copy, or hand it to another app. Phones stay
 * portrait in chat, but this surface unlocks landscape so a picture or listing
 * can use the long side.
 *
 * Leaving is the back button's job, or a drag in from the left edge — the pop
 * gesture a native `Modal` has no equivalent of on iOS. A tap on the picture
 * only gets the chrome out of the way, so a finger that lands while lining up
 * a pinch cannot close the thing it was reaching for.
 */
export function FilePreviewModal({ state, covered = [], ports, onDismiss, onStartTransfer, onRetry, generationPorts, documentPorts, comments, overlay }: FilePreviewModalProps) {
  const { tokens: { colors } } = useMobileTheme()
  const [chromeVisible, setChromeVisible] = useState(true)
  const [feedback, setFeedback] = useState<PreviewFeedback | null>(null)
  const toggleChrome = useCallback(() => setChromeVisible((visible) => !visible), [])
  // Every new target arrives with its chrome up, whatever the last one was left at.
  const target = state?.kind === 'image' ? state.src : state?.kind === 'mermaid' ? state.svg : state?.kind === 'video' ? state.localUri : state?.path
  const [shownTarget, setShownTarget] = useState(target)
  if (shownTarget !== target) {
    setShownTarget(target)
    setChromeVisible(true)
    setFeedback(null)
  }

  // Add to Chat lands in a composer the preview covers, so say it happened.
  const pagePorts = useMemo(() => {
    const add = documentPorts?.addSelectionToChat
    return add ? {
      ...documentPorts,
      addSelectionToChat: async (text: string) => {
        await add(text)
        setFeedback({ message: FILE_PREVIEW_TEXT.addedToChat, tone: 'info' })
      },
    } : documentPorts
  }, [documentPorts])

  useEffect(() => {
    if (!feedback || feedback.tone === 'error' || feedback.offerSettings) return
    const handle = setTimeout(() => setFeedback(null), FEEDBACK_MS)
    return () => clearTimeout(handle)
  }, [feedback])

  return (
    <Modal
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}
      transparent
      visible={!!state}
      animationType="fade"
      presentationStyle="overFullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onDismiss}
    >
      {state ? (
        // A native Modal is its own window, so menus need a host of their own inside it.
        <MenuHost>
          {/* Tapping the picture clears the status bar along with the chrome. */}
          <WindowStatusBar hidden={state.kind === 'image' && !chromeVisible} />
          <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]} accessibilityViewIsModal onAccessibilityEscape={onDismiss}>
            <DocumentLayers pages={[...covered, state]} ports={pagePorts} comments={comments} />
            {isDocumentPage(state) ? null : (
              <PreviewBody state={state} chromeVisible={chromeVisible} onToggleChrome={toggleChrome} onStartTransfer={onStartTransfer} onRetry={onRetry} generationPorts={generationPorts} />
            )}
            <EdgeSwipeArea onSwipe={onDismiss} />
            <PreviewChrome state={state} ports={ports} onDismiss={onDismiss} onFeedback={setFeedback} visible={state.kind !== 'image' || chromeVisible} />
            {feedback ? (
              <PreviewFeedbackHud feedback={feedback} onOpenSettings={ports.openSettings} onDismiss={() => setFeedback(null)} />
            ) : null}
          </View>
          {overlay}
        </MenuHost>
      ) : null}
    </Modal>
  )
}

/** Height the chrome row takes; in-flow bodies start below it. */
const CHROME_ROW_HEIGHT = 48

/**
 * A page the chat renderer owns: a text file, or a Markdown file still
 * loading. Starting the renderer at `loading` overlaps its boot with the host
 * read; any other name may still turn out to be a picture or a PDF.
 */
function isDocumentPage(state: FilePreviewState): state is Extract<FilePreviewState, { kind: 'text' | 'loading' }> {
  return state.kind === 'text' || (state.kind === 'loading' && isMarkdownFileName(state.name))
}

/**
 * Every document page in the stack, the current one on top. A covered document
 * stays mounted under the page opened from it — a diagram, a picture, a linked
 * file — so going back shows it as it was left instead of booting the renderer
 * again. A page's key is its stack position, so it survives being covered.
 */
function DocumentLayers({ pages, ports, comments }: { pages: readonly FilePreviewState[]; ports?: MarkdownDocumentPorts; comments?: HostInbound }) {
  const insets = useSafeAreaInsets()
  const offset = { paddingTop: insets.top + CHROME_ROW_HEIGHT, paddingLeft: insets.left, paddingRight: insets.right }
  return pages.map((page, index) => {
    if (!isDocumentPage(page)) return null
    const current = index === pages.length - 1
    return (
      <View
        key={`${index}:${page.path}`}
        style={[StyleSheet.absoluteFill, offset, !current && styles.covered]}
        pointerEvents={current ? 'auto' : 'none'}
        accessibilityElementsHidden={!current}
        importantForAccessibility={current ? 'auto' : 'no-hide-descendants'}
      >
        {page.kind === 'text' && !page.markdown
          ? <CodeDocumentView text={page.text} path={page.path} line={page.line} ports={ports} comments={comments} placeholder={<LoadingBody />} />
          : <MarkdownDocumentView text={page.kind === 'text' ? page.text : undefined} path={page.path} ports={ports} comments={comments} placeholder={<LoadingBody />} />}
      </View>
    )
  })
}

function PreviewBody({ state, chromeVisible, onToggleChrome, onStartTransfer, onRetry, generationPorts }: {
  state: FilePreviewState
  chromeVisible: boolean
  onToggleChrome: () => void
  onStartTransfer: () => void
  onRetry: () => void
  generationPorts?: ImageGenerationPorts
}) {
  const { tokens: { colors, spacing } } = useMobileTheme()
  const { t } = useMobileLocale()
  const insets = useSafeAreaInsets()
  // The picture sits under the chrome so it can use the whole screen; every
  // other body starts below it, or its first lines would be covered. Horizontal
  // insets keep a landscape listing off the notch.
  const offset = state.kind === 'image' ? undefined : {
    paddingTop: insets.top + CHROME_ROW_HEIGHT,
    paddingLeft: insets.left,
    paddingRight: insets.right,
  }

  if (state.kind === 'mermaid') {
    return (
      <View style={[styles.flex, offset]}>
        <ZoomableMermaid svg={state.svg} />
      </View>
    )
  }

  if (state.kind === 'video') {
    return (
      <View style={[styles.flex, offset, { backgroundColor: colors.background }]}>
        <VideoPlayerView key={state.localUri} uri={state.localUri} label={state.name} />
      </View>
    )
  }

  if (state.kind === 'model') {
    return (
      <View style={[styles.flex, offset, { backgroundColor: colors.background }]}>
        <ZoomableModel key={state.localUri} uri={state.localUri} name={state.name} />
      </View>
    )
  }

  if (state.kind === 'pdf') {
    return (
      <View style={[styles.flex, offset, { backgroundColor: colors.background }]}>
        <PdfPages key={state.localUri} uri={state.localUri} name={state.name} />
      </View>
    )
  }

  if (state.kind === 'image') {
    return (
      <ZoomableImage
        key={state.src}
        src={state.src}
        label={state.label ?? state.name}
        generation={state.generation}
        generationPorts={generationPorts}
        chromeVisible={chromeVisible}
        onToggleChrome={onToggleChrome}
      />
    )
  }

  if (state.kind === 'loading') {
    return <View style={[styles.flex, offset]}><LoadingBody /></View>
  }

  if (state.kind === 'error') {
    return (
      <View style={[styles.center, offset, { paddingLeft: spacing.lg + insets.left, paddingRight: spacing.lg + insets.right }]}>
        <CircleAlert color={colors.error} size={28} />
        <Text accessibilityRole="alert" style={{ color: colors.error, fontSize: 13, textAlign: 'center' }}>{state.message}</Text>
        <Button label={FILE_PREVIEW_TEXT.retry} variant="secondary" onPress={onRetry} />
      </View>
    )
  }

  if (state.kind === 'transfer') {
    return (
      <View style={[styles.center, offset, { paddingLeft: spacing.lg + insets.left, paddingRight: spacing.lg + insets.right }]}>
        <FileDown color={colors.primary} size={28} />
        <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: '500', textAlign: 'center' }}>{state.name}</Text>
        <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>{formatFileSize(state.size)} · {state.mimeType}</Text>
        {state.phase === 'ready'
          ? <Text style={{ color: colors.mutedForeground, fontSize: 13, lineHeight: 19, textAlign: 'center' }}>{t(FILE_PREVIEW_TEXT.ready)}</Text>
          : null}
        {state.phase === 'downloading'
          ? <TransferProgress receivedBytes={state.receivedBytes ?? 0} size={state.size} />
          : state.phase === 'idle' && state.needsConfirm
            ? <Button label={FILE_PREVIEW_TEXT.download} icon={FileDown} onPress={onStartTransfer} />
            : null}
      </View>
    )
  }

  // Text pages are documents (`DocumentLayers`) and never get here.
  return null
}

function LoadingBody() {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  return (
    <View style={styles.center}>
      <ActivityIndicator color={colors.primary} />
      <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>{t(FILE_PREVIEW_TEXT.loading)}</Text>
    </View>
  )
}

function TransferProgress({ receivedBytes, size }: { receivedBytes: number; size: number }) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const received = Math.max(0, Math.min(size, receivedBytes))
  const percent = size > 0 ? Math.round((received / size) * 100) : 0
  return (
    <View
      style={styles.progress}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: percent }}
      testID="file-preview-download-progress"
    >
      <View style={styles.progressRow}>
        <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>{t(FILE_PREVIEW_TEXT.downloading)}</Text>
        <Text style={{ color: colors.foreground, fontSize: 12 }}>
          {formatFileSize(received)} / {formatFileSize(size)}
        </Text>
      </View>
      <View style={[styles.track, { backgroundColor: colors.muted }]}>
        <View style={[styles.fill, { width: `${percent}%`, backgroundColor: colors.primary }]} />
      </View>
    </View>
  )
}

/** Back, title and the more menu, laid over the body inside the safe area. */
function PreviewChrome({ state, ports, onDismiss, onFeedback, visible }: {
  state: FilePreviewState
  ports: MediaPorts
  onDismiss: () => void
  onFeedback: (feedback: PreviewFeedback | null) => void
  visible: boolean
}) {
  const { tokens: { colors, spacing } } = useMobileTheme()
  const { t } = useMobileLocale()
  const insets = useSafeAreaInsets()
  const menu = useMenuAnchor()
  const opacity = useFade(visible)
  const [busy, setBusy] = useState(false)
  const actions = filePreviewMenu(state)
  const iconName = previewChromeIconName(state)
  const title = state.kind === 'image'
    ? state.label ?? state.name
    : state.kind === 'mermaid' ? t(FILE_PREVIEW_TEXT.mermaid) : state.name

  const run = async (action: () => Promise<{ message: string; offerSettings: boolean } | null>) => {
    menu.close()
    if (busy) return
    setBusy(true)
    onFeedback(null)
    try {
      const result = await action()
      if (result) onFeedback({ message: result.message, tone: result.offerSettings ? 'error' : 'info', offerSettings: result.offerSettings })
    } catch (cause) {
      onFeedback({ message: cause instanceof Error ? cause.message : String(cause), tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const save = () => run(async () => {
    const source = previewLocalSource(state)
    if (!source) return null
    return describeSaveOutcome(await ports.save(source, actions.save.toPhotos))
  })
  const share = () => run(async () => {
    const source = previewLocalSource(state)
    if (source) await ports.share(source)
    return null
  })

  // The row is opaque over every body, the picture included. A picture is
  // taller than the screen more often than not, so the alternative was white
  // text on whatever happened to be under it. Tapping the picture takes the
  // row away when the covered strip is the part worth seeing.
  return (
    <Animated.View
      pointerEvents={visible ? 'box-none' : 'none'}
      style={[styles.chrome, {
        paddingTop: insets.top,
        paddingLeft: Math.max(insets.left, spacing.xs),
        paddingRight: Math.max(insets.right, spacing.xs),
        backgroundColor: colors.background,
        opacity,
      }]}
    >
      <View style={styles.chromeRow}>
        <IconButton icon={ArrowLeft} label="Back" onPress={onDismiss} chrome="plain" color={colors.foreground} />
        <View style={styles.titleRow}>
          {iconName ? (
            <View testID="file-preview-type-icon" collapsable={false} style={styles.titleIcon}>
              <FileTypeIcon name={iconName} size={16} />
            </View>
          ) : null}
          <Text numberOfLines={1} style={[styles.title, { color: colors.foreground }]}>{title}</Text>
        </View>
        <IconButton buttonRef={menu.ref} icon={MoreHorizontal} label={FILE_PREVIEW_TEXT.more} onPress={menu.open}
          chrome="plain" color={colors.foreground} spinning={busy} disabled={busy} />
      </View>
      <AnchoredMenu anchor={menu.anchor} title={FILE_PREVIEW_TEXT.menuTitle} onDismiss={menu.close} width={240}>
        <MenuRow label={actions.save.toPhotos ? FILE_PREVIEW_TEXT.saveToPhotos : FILE_PREVIEW_TEXT.saveToFiles}
          leading={actions.save.toPhotos
            ? <ImageDown size={18} color={colors.mutedForeground} />
            : <FolderDown size={18} color={colors.mutedForeground} />}
          disabled={!actions.save.enabled} onPress={() => void save()} />
        <MenuRow label={FILE_PREVIEW_TEXT.share} leading={<Share2 size={18} color={colors.mutedForeground} />}
          disabled={!actions.share.enabled} onPress={() => void share()} />
      </AnchoredMenu>
    </Animated.View>
  )
}

function PreviewFeedbackHud({ feedback, onOpenSettings, onDismiss }: {
  feedback: PreviewFeedback
  onOpenSettings: () => void
  onDismiss: () => void
}) {
  const { tokens: { colors, radius, shadows } } = useMobileTheme()
  const { t } = useMobileLocale()
  const insets = useSafeAreaInsets()
  const [scale] = useState(() => new Animated.Value(0.94))
  const isError = feedback.tone === 'error'
  const accent = isError ? colors.error : colors.success

  useEffect(() => {
    scale.setValue(0.94)
    const animation = Animated.spring(scale, { toValue: 1, useNativeDriver: true, speed: 24, bounciness: 6 })
    animation.start()
    return () => animation.stop()
  }, [feedback, scale])

  return (
    <View
      pointerEvents={isError ? 'box-none' : 'none'}
      style={[StyleSheet.absoluteFill, styles.hudOverlay, {
        paddingLeft: insets.left + 24,
        paddingRight: insets.right + 24,
      }]}
    >
      <Animated.View
        testID="file-preview-feedback-hud"
        accessibilityLiveRegion={isError ? 'assertive' : 'polite'}
        style={[styles.hudCard, shadows.popover, {
          backgroundColor: colors.surface,
          borderColor: isError ? colors.error : colors.border,
          borderRadius: radius.lg + 4,
          transform: [{ scale }],
        }]}
      >
        {isError ? (
          <IconButton
            icon={X}
            label="Close"
            iconSize={16}
            hitSlop={8}
            chrome="plain"
            color={colors.mutedForeground}
            onPress={onDismiss}
            style={styles.hudClose}
          />
        ) : null}
        <View style={[styles.hudBadge, { backgroundColor: `${accent}20`, borderRadius: radius.pill }]}>
          {isError
            ? <CircleAlert color={accent} size={22} />
            : <Check color={accent} size={22} strokeWidth={2.5} />}
        </View>
        <Text style={[styles.hudMessage, { color: colors.foreground }]}>{t(feedback.message)}</Text>
        {feedback.offerSettings ? (
          <Button label={FILE_PREVIEW_TEXT.openSettings} variant="secondary" onPress={onOpenSettings} />
        ) : null}
      </Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // Hidden, not unmounted or collapsed: a zero-size WebView would reflow and lose its scroll.
  covered: { opacity: 0 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 16 },
  progress: { width: 280, maxWidth: '100%', gap: 8 },
  progressRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  track: { height: 4, borderRadius: 999, overflow: 'hidden' },
  fill: { height: 4, borderRadius: 999 },
  // Above the edge-swipe strip, or its 18px would cover the left of the back button.
  chrome: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 3 },
  chromeRow: { flexDirection: 'row', alignItems: 'center', gap: 4, height: CHROME_ROW_HEIGHT },
  titleRow: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  titleIcon: { flexShrink: 0 },
  title: { flexShrink: 1, textAlign: 'center', fontSize: 14, fontWeight: '600' },
  hudOverlay: { alignItems: 'center', justifyContent: 'center', zIndex: 4 },
  hudCard: { minWidth: 176, maxWidth: 280, paddingHorizontal: 24, paddingVertical: 18, borderWidth: 1, alignItems: 'center', gap: 10 },
  hudClose: { position: 'absolute', top: 6, right: 6, width: 30, height: 30 },
  hudBadge: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  hudMessage: { textAlign: 'center', fontSize: 15, fontWeight: '500', lineHeight: 21 },
})
