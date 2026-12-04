const playingByDocument = new WeakMap<Document, Set<HTMLMediaElement>>()

/**
 * The media that is playing in a document. Playback events keep the set current,
 * so a snapshot does not search the whole document for `video` and `audio` on
 * every observer batch. The listeners sit on the window: its capture phase runs
 * before any listener on the document, including the ones that take a snapshot
 * in response to the same event.
 */
function playingMedia(doc: Document): Set<HTMLMediaElement> {
  const known = playingByDocument.get(doc)
  if (known) return known
  const playing = new Set([...doc.querySelectorAll<HTMLMediaElement>('video, audio')].filter(media => !media.paused && !media.ended))
  const sync = (event: Event) => {
    const media = event.target as HTMLMediaElement | null
    if (!media || (media.nodeName !== 'VIDEO' && media.nodeName !== 'AUDIO')) return
    if (media.paused || media.ended) playing.delete(media)
    else playing.add(media)
  }
  const target: EventTarget = doc.defaultView ?? doc
  for (const type of ['play', 'playing', 'pause', 'ended', 'emptied']) target.addEventListener(type, sync, true)
  playingByDocument.set(doc, playing)
  return playing
}

/** Keep live browser interactions connected while their content leaves the viewport. */
export function transcriptInteractionSnapshot(doc: Document): (element: Element) => boolean {
  const active = doc.activeElement === doc.body ? null : doc.activeElement
  const selection = doc.getSelection()
  const ranges = selection && !selection.isCollapsed
    ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
    : []
  // Removing a playing element pauses it without a synchronous event.
  const playing = [...playingMedia(doc)].filter(media => media.isConnected && !media.paused && !media.ended)
  return element => !!(active && element.contains(active))
    || ranges.some(range => range.intersectsNode(element))
    || playing.some(media => element.contains(media))
}
