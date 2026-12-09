# Image AI editor

`ImageAIEditor` (`src/renderer/src/components/chat/image-ai-editor/`) lets a
person say what an image model should change, by marking the picture instead of
describing positions in words. It never changes pixels itself. The annotation
editor next to it (`image-editor/`) is the opposite: it bakes strokes into a
copy of the picture for people to read.

## Entry

Every image surface gets **Edit with AI** from `useImageMenuItems`
(`image-shared.tsx`) when the picture has a path. The item calls
`openImageAIEditor` in the leaf module `image-ai-editor-host.ts`; the single
`ImageAIEditorHost` in `App.tsx` shows the full-window dialog and loads the
editor on first use. Other entry points call the same opener. A full-window
viewer the editor was opened from closes itself (`useYieldToImageAIEditor`),
and the editor keeps the keys it uses from anything left underneath.

## What the user marks

All geometry is in original-image pixels (`image-ai-editor-model.ts`).

- **Target**: a box drawn by hand, with an optional name. `source` is where the
  thing is and never moves; `target` is where the user wants it. Dragging the
  box moves the target, a corner resizes it (Shift keeps the proportions),
  the knob rotates it (Shift snaps to 15°). The three combine, and the request
  describes each one that differs from the source. Clicking a box opens its
  menu; once it is dragged, resized or rotated the menu shrinks to **Done**,
  which lets go of it, and ×, which puts the box back where that round of
  adjustments started.
- **Per-target action**: describe a change, set a colour (`#RRGGBB`), remove it
  from the image, or extract it. Remove and extract drop the transform.
- **Mask**: brush and eraser strokes, kept as vectors and rendered on export.
- **Image-wide**: remove the background, and a free-text instruction.
- **Composer**: the bottom bar is the image composer itself
  (`ImageComposerBody`, shared with `superone.image`): its prompt is the
  instruction, with the same model, size and run-mode controls. Above the
  prompt, each mark shows as the chip the chat input will show
  (`ImageEditChip`); a click picks the target, or the brush for the mask, and
  × drops it.
- **SVG source**: its top-level groups are listed as layers. A layer can be
  hidden, or marked as a target (its painted bounds become the box). The SVG is
  only ever shown through `<img>`, so nothing in it runs.

## What is handed over

`buildAiEditResult` (`image-ai-editor-export.ts`) produces pictures at the
original's exact pixel size, so coordinates line up across all of them:

| Picture | Content |
|---|---|
| guide | The original with the markup drawn on it: solid numbered box = where a target is, dashed box `N′` = where it should go, red tint = mask |
| mask | White where the brush painted, black elsewhere |
| raster original | PNG rendering, used when the source cannot be sent as it is (SVG) |

**Attach Guide** (on by default) can leave the guide out, so the request relies
on its text alone: the boxes' coordinates, and the mask picture, which text
cannot replace. Image models place edits far less reliably from coordinates
than from drawn boxes, so the switch exists to compare the two.

`buildAiEditRequest` (`image-ai-editor-prompt.ts`) writes the English request
as an intro (the picture, its companions, how to read positions) and one entry
per change: each target, the mask, background removal, the instruction. An
entry's text stands on its own, and a target keeps the number drawn on the
guide, so a change can be dropped without rewriting the rest.
`buildAiEditPrompt` joins them into one text. Boxes are
`[left, top, right, bottom]` in pixels plus the same box as fractions of the
image size, so they survive a downscaled copy. It carries no vendor syntax; an
encoder for a specific model's mask or coordinate format starts from the same
result.

The composer's run mode picks the exit (`image-ai-editor-handoff.ts`):

- **Send to Agent** attaches the original, guide and mask to the chat input and
  stages the request there (`chatInputAPI.addImageEdit`), naming pictures by
  file name. The request states the original's path and asks for it as the
  first reference, which is what **Compare with Source** later reads.
  - The composer shows one chip per change (`ImageEditChips`), labelled with
    what it does ("Move Buildings"); × drops that change, and an edit goes with
    its last chip.
  - The pictures are made once, at hand-over, and stay attached. A removed
    change leaves its box or mask in them, so the request names those leftovers
    (`ignored`) for the agent to skip.
  - The edit waits in the session's `imageEdits`, mirrored across windows like
    the rest of the draft.
  - On send, each change becomes a message context
    (`image-edit:<kind>:<edit>:<change>`, `imageEditContexts`). Their contents
    in order are the `<image_edit>` block the agent reads, so the bubble draws
    the same chips on every host and a Resend rebuilds the same text.
- **Generate** runs in the editor with the chosen model
  (`buildAiEditGeneration`): the original, guide and mask go as references,
  named by position in the prompt, followed by pictures the user added in the
  composer. There is no mask channel yet, so the mask travels as a reference
  picture. The run belongs to the editor rather than the composer slot
  (`holdMediaRun`); closing the editor cancels it. A remote draft session is
  created first (`prepareMediaTarget`), and the results go to that session.

## Related display behaviour

- Transparent pixels show on a checkerboard (`.image-checkerboard`) in the
  editor and in `ImagePreview`.
- `ImagePreview` scales an SVG to fill the view regardless of its declared size.
- The generated-image viewer offers **Compare with Source** (`ImageCompare`)
  when the item has reference images; the first reference is the source.
- `readFileAsDataUri` reads `.svg`; adding an SVG to the chat attaches a PNG
  rendering (`rasterizeSvg` in `lib/svg-source.ts`) and notes the file's path.
