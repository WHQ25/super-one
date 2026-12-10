/**
 * `name`, numbered past the names a draft already holds (`image.png` → `image-2.png`).
 * The agent tells a draft's attachments apart by name: in the attachment note
 * and where a chip sits in the text.
 */
export function uniqueAttachmentName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name
  const dot = name.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}${ext}`
    if (!taken.has(candidate)) return candidate
  }
}

/** A namer that hands out names unique against `taken` and against each other. */
export function attachmentNamer(taken: Iterable<string>): (name: string) => string {
  const used = new Set(taken)
  return (name) => {
    const unique = uniqueAttachmentName(name, used)
    used.add(unique)
    return unique
  }
}
