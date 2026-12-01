import { extensionOf } from '@superone/shared/file-preview'
import { useEvent } from 'expo'
import { VideoView, useVideoPlayer } from 'expo-video'
import { CircleAlert } from 'lucide-react-native'
import { useEffect } from 'react'
import { StyleSheet, View } from 'react-native'
import { recordDiagnostic } from '../diagnostic-log'
import { FILE_PREVIEW_TEXT } from '../file-preview-state'
import { useMobileLocale } from '../i18n/context'
import { useMobileTheme } from '../theme/context'
import { Text } from './text'

/**
 * The body a downloaded clip plays in: the platform player over the cache
 * file, with its own transport controls, fullscreen and scrubbing. Playback
 * starts on its own — the user tapped a poster to get here, so the first
 * thing they should see is the clip moving, not a second play button.
 *
 * Failure is the one state the native controls do not report: a container
 * the platform decoder rejects sits on a black view forever. The player's
 * `status` covers it, and the message sits where the frame would be, with the
 * platform's reason under it and in the diagnostic log.
 */
export function VideoPlayerView({ uri, label }: { uri: string; label: string }) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = false
    instance.play()
  })
  const { status, error } = useEvent(player, 'statusChange', { status: player.status, error: undefined })
  const reason = error ? redactSource(error.message, uri) : undefined

  useEffect(() => {
    if (status !== 'error') return
    recordDiagnostic('file-preview.video', { step: 'error', ext: extensionOf(label), message: reason ?? null })
  }, [status, reason, label])

  return (
    <View style={[styles.body, { backgroundColor: colors.background }]} testID="file-preview-video">
      {status === 'error' ? (
        <View style={styles.error}>
          <CircleAlert color={colors.error} size={28} />
          <Text accessibilityRole="alert" style={{ color: colors.error, fontSize: 13, textAlign: 'center' }}>{t(FILE_PREVIEW_TEXT.videoFailed)}</Text>
          {reason ? (
            <Text selectable testID="file-preview-video-error" style={{ color: colors.mutedForeground, fontSize: 12, textAlign: 'center' }}>{reason}</Text>
          ) : null}
        </View>
      ) : (
        <VideoView
          player={player}
          style={styles.video}
          contentFit="contain"
          nativeControls
          fullscreenOptions={{ enable: true }}
          allowsPictureInPicture={false}
          accessibilityLabel={label}
        />
      )}
    </View>
  )
}

/**
 * The diagnostic log takes no file paths, and the cache URI names the file.
 * Native players quote it as given, as a bare path, or percent-decoded.
 */
function redactSource(message: string, uri: string): string {
  const path = uri.replace(/^file:\/\//, '')
  let decoded = path
  try { decoded = decodeURI(path) } catch { /* keep the raw path */ }
  return [uri, path, decoded].reduce((text, form) => text.split(form).join('<video>'), message)
}

const styles = StyleSheet.create({
  body: { flex: 1 },
  video: { flex: 1 },
  error: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 16 },
})
