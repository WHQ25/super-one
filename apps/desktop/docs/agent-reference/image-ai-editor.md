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

- **Target**: a box drawn by hand, with an optional name and exactly one task
  (`AiSelectionAction`): describe a change (the default), transform, set a
  colour (`#RRGGBB`), extract it, or remove it. `setSelectionAction` switches
  the task and drops what the previous one set, and the request reads only the
  current task's field. `source` is where the thing is and never moves;
  `target` differs from it only for a transform.
- **Editing a target**: a box just drawn opens its menu; picking a target again,
  on the stage or from its prompt chip, shows its summary (what its chip says),
  which opens the menu, or × discards the target. Only the target whose menu is
  open can be dragged (past a 3 px threshold, so a click keeps the task), resized
  at a corner (Shift keeps the proportions) or rotated at the knob (Shift snaps
  to 15°); doing so makes transforming it the task. The menu shows the task
  picker, the name and the current task's input with its Done: in the note for
  describe, in the swatches for colour, in the name for extract, and in the
  transform readout, whose reset turns the target back into a description.
  Picking remove finishes at once. Right after a drag the panel shrinks to
  **Done**, which lets go of the target, and ×, which restores it as it was
  before that round, task included.
- **On the stage**: boxes are soft white and only the selected target's label
  takes the accent colour; a transformed box is tinted and joined corner to
  corner to the outline of where it was; a removed target carries a red chip
  under its box (inside it at the picture's bottom edge), which gives way to a
  red summary while the target is picked. The guide picture
  keeps a colour per number.
- **Mask**: brush and eraser strokes, kept as vectors and rendered on export.
- **Image-wide**: remove the background, and a free-text instruction.
- **Composer**: the bottom bar is the image composer itself
  (`ImageComposerBody`, shared with `superone.image`): its prompt is the
  instruction, with the same model, options and send controls. Each mark sits
  in the prompt beside the reference pictures as an inline chip
  (`ImagePromptField`, passed through `ImageComposerBody`'s `marks`), styled as
  the chat input's mention chips and labelled like the chip the chat input
  will show; hovering it shows the text the request carries for that mark, a
  click picks the target, or the brush for the mask, and deleting the chip
  drops the mark. The prompt keeps a mark as a private-use token around its id
  (`prompt-tokens.ts`, `image-ai-editor-mark-tokens.ts`): marks added or
  removed on the stage, by undo too, are appended or dropped, and the request
  reads each token as `target N` or `the masked area`. A prompt of chips alone
  is no instruction, and shows no placeholder; a removal's chip is red. Remove
  Background and Attach Guide sit in the composer's More Settings panel.
  Pictures dragged or pasted into the prompt travel after the original, guide
  and mask on both exits; their chips read as the image's ordinal for a model
  (`imageOrdinal`) or as the file name for the agent.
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

**Attach Guide** (off by default) can include the marked-up guide picture when
enabled; by default the request relies on its text alone (boxes' coordinates)
plus the mask picture when brushed.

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

- **Send to Agent** stages the edit in the chat input with one insert
  (`chatInputAPI.insertImageEdit`) without attaching image pixels: only the
  prompt text, each mark as a change chip (`ImageEditNode`, the same
  `ImageEditMentionChip` as the prompt's), and each reference picture as an
  inline file mention chip where its token sat. A change the prompt has no
  place for (Remove Background) follows it; when there are no marks at all, a
  fallback edit chip named after the original leads the prompt so the edit
  context stays attached. The original's path on disk, plus persisted file
  paths for any mask, explicitly enabled guide, or reference picture
  (`stageImagePath`), are passed in the `<image_edit>` request text (for remote
  sessions, files are staged into the session's sync zone and `uploadPaths`
  holds sending until ready); the request asks for the original as the first
  reference, which is what **Compare with Source** later reads.
  - The request itself (`intro`, one text per change) waits in the session's
    `imageEdits`, mirrored across windows like the rest of the draft. A chip
    sends as a `<superone-image-edit>` tag (`image-edit-tags.ts`) naming its
    change the way the request does (`target 1`, `the masked area`), so the
    agent reads the sentence as written.
  - On send, the changes whose tags the text still holds become message
    contexts (`image-edit:<kind>:<edit>:<change>`, `imageEditToSend`,
    `imageEditContexts`); their contents in order are the `<image_edit>` block
    the agent reads, and a Resend rebuilds the same text. Deleting a chip drops
    its change. The pictures were made at hand-over and keep its box or mask,
    so the request names those leftovers (`ignored`) for the agent to skip. With
    no chip left the intro still goes while the original is attached, and the
    edit goes with it otherwise.
  - The bubble draws each tag as the chip, from the context it names, and keeps
    the contexts above its text only for older messages (whose instruction was
    a change of its own) and an edit left without chips.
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
- The generated-image viewer offers **Compare with Source** (`image-ai-editor/ImageCompare`)
  when the item has reference images; the first reference is the source.
- `readFileAsDataUri` reads `.svg`; adding an SVG to the chat attaches a PNG
  rendering (`rasterizeSvg` in `lib/svg-source.ts`) and notes the file's path.
