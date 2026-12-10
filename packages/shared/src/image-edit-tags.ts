/**
 * Wire format for a change from the AI image editor where the user's message
 * mentions it. `name` is how the request's `<image_edit>` block refers to the
 * change (`target 1`, `the masked area`), so the agent reads the sentence as
 * written; `id` is the app id of the message context that carries the change,
 * which the bubble draws as a chip.
 *
 *   <superone-image-edit><name>target 1</name><id>image-edit:move:e1:0</id></superone-image-edit>
 *
 * Both values are generated, never typed, so they need no escaping.
 */
export const IMAGE_EDIT_TAG_REGEX = /<superone-image-edit>\s*<name>([\s\S]*?)<\/name>\s*<id>([\s\S]*?)<\/id>\s*<\/superone-image-edit>/g

export function wrapImageEditMention(contextId: string, name: string): string {
  return `<superone-image-edit><name>${name}</name><id>${contextId}</id></superone-image-edit>`
}

/** The context ids a message's text mentions, in order. */
export function imageEditTagIds(text: string): string[] {
  return Array.from(text.matchAll(IMAGE_EDIT_TAG_REGEX), (match) => match[2]!.trim())
}
