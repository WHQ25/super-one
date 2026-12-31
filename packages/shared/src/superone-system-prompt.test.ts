import { describe, expect, it } from 'vitest'
import { acpHostContextText, antigravitySystemPromptAppend, superoneSystemPrompt, ANTIGRAVITY_SYSTEM_PROMPT_APPEND, SUPERONE_SYSTEM_PROMPT_APPEND } from './superone-system-prompt'
import { TERMINAL_TABS_DESCRIPTION } from './superone-tool-descriptions'
import { BROWSER_MEMORY_DISCOVERY_HINT, MEMORY_READ_POLICY, MEMORY_WRITE_POLICY } from './browser-memory'
import { COMPUTER_MEMORY_DISCOVERY_HINT, DEVICE_MEMORY_DISCOVERY_HINT, INTERACTION_MEMORY_TOOL_DEFS } from './interaction-memory'

describe('SUPERONE_SYSTEM_PROMPT_APPEND', () => {
  it('requires tags on the first session_rename and allows inventing labels', () => {
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/session_rename/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/Always include `tags`/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/invent/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).not.toMatch(/do not invent/i)
  })

  it('routes commands by lifecycle, not by duration or by the built-in preference', () => {
    // The generic "prefer built-in tools" rule predates terminal_tabs; without an
    // explicit carve-out the model reads terminal_tabs run as the suitable built-in
    // for every command and routes builds and tests through it.
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/Running commands is the exception: your own shell tool stays the default/)
    const terminals = SUPERONE_SYSTEM_PROMPT_APPEND.match(/^Terminals: .*$/m)?.[0].replace(/\s+/g, ' ')
    expect(terminals).toMatch(/finish without input in your shell tool, regardless of duration/)
    expect(terminals).toMatch(/terminal_tabs run only for commands that run until stopped .* or need keyboard input/)
    expect(terminals).not.toMatch(/would not work in the shell tool/)
    expect(TERMINAL_TABS_DESCRIPTION).toMatch(/^Only for commands that run until stopped/)
    expect(TERMINAL_TABS_DESCRIPTION).toMatch(/use your shell tool, even if slow/)
  })

  it('names the trigger for session_suggest_task', () => {
    // Claude defers MCP tools, so the tool description is invisible until loaded;
    // without a trigger here the model never reaches for it.
    const sideIssues = SUPERONE_SYSTEM_PROMPT_APPEND.match(/^Side issues: .*$/m)?.[0]
    expect(sideIssues).toMatch(/outside the current task/)
    expect(sideIssues).toMatch(/session_suggest_task/)
    expect(sideIssues).toMatch(/keep working on the current task/)
  })

  it('points file delivery to the phone at Markdown links, not at a tool', () => {
    // The phone renders file links as chips that open the preview with save / share,
    // so the model must not look for (or wait on) a dedicated share tool.
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/file chips .* on the user's phone/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/no separate tool for sending a file to a phone/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).not.toMatch(/mobile_share_file/)
  })

  it('keeps the memory read boundary consistent across the host prompt, tools and returned hints', () => {
    const surfaces = [
      SUPERONE_SYSTEM_PROMPT_APPEND,
      BROWSER_MEMORY_DISCOVERY_HINT,
      COMPUTER_MEMORY_DISCOVERY_HINT,
      DEVICE_MEMORY_DISCOVERY_HINT,
      ...INTERACTION_MEMORY_TOOL_DEFS.filter(def => def.name.endsWith('_read')).map(def => def.description),
    ]
    for (const surface of surfaces) expect(surface).toContain(MEMORY_READ_POLICY)
    expect(MEMORY_READ_POLICY).toMatch(/sign-in.*forms.*multi-step flows/)
    expect(MEMORY_READ_POLICY).toMatch(/content is blocked/)
    expect(MEMORY_READ_POLICY).toMatch(/Skip routine reading.*scrolling.*expanding content/)
    expect(MEMORY_READ_POLICY).toMatch(/Reuse an index.*this session/)
  })

  it('requires assessment without making memory writes a completion step', () => {
    expect(MEMORY_WRITE_POLICY).toMatch(/verified, reusable, non-obvious/)
    expect(MEMORY_WRITE_POLICY).toMatch(/specific future failure.*substantial repeated investigation/)
    expect(MEMORY_WRITE_POLICY).toMatch(/When uncertain, do not write/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/Before finishing.*assess whether/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/Do not report assessments that result in no write/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toContain('read_manual({ domain: "product", topic: "memory" })')
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).not.toMatch(/Before ending the turn, save|one topic per task/)
    for (const def of INTERACTION_MEMORY_TOOL_DEFS.filter(def => def.name.endsWith('_write'))) {
      expect(def.description).toContain(MEMORY_WRITE_POLICY)
    }
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toContain(MEMORY_WRITE_POLICY)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).not.toMatch(/surprised|part of every browser/)
  })

  it('allows requested captures and inspection while omitting captures without user-facing value', () => {
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/user requested.*capture/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/directly supports a visual claim/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/Screenshots needed to inspect content are allowed/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/Omit captures that only document/)
  })

  it('tells the model how to keep a spaced media path valid Markdown', () => {
    // Device captures live under `Application Support/SuperOne …`; a bare path
    // with spaces is not a CommonMark destination and renders as literal text.
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/angle brackets/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toMatch(/!\[screenshot\]\(<\/Users\/me\/Library\/Application Support\/SuperOne\/shot\.png>\)/)
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toContain('@native/ui/media-gallery')
    expect(SUPERONE_SYSTEM_PROMPT_APPEND).toContain('@native/ui/files-previewer')
  })

  it('tells antigravity that image-generator subagent images are displayed automatically', () => {
    expect(ANTIGRAVITY_SYSTEM_PROMPT_APPEND).toContain('`image-generator` subagent')
    expect(ANTIGRAVITY_SYSTEM_PROMPT_APPEND).toMatch(/displayed automatically/)
    expect(ANTIGRAVITY_SYSTEM_PROMPT_APPEND).toMatch(/Do not embed or link the generated image again/)
  })
})

describe('Bot Home host instructions', () => {
  it.each([superoneSystemPrompt, acpHostContextText, antigravitySystemPromptAppend])(
    'only offers explicit publication for Home in %s', (compose) => {
      const extra = '<superone-bot>\n<superone-bot-home>Use bot_home_post</superone-bot-home>\n</superone-bot>'
      const home = compose(extra)
      expect(home).toContain(extra)
      expect(home).toContain('For Mermaid diagrams')
      expect(home).not.toMatch(/widget_show|session_suggest_task|displayed automatically/)
      expect(compose('<superone-bot>work</superone-bot>')).toContain('session_suggest_task')
      expect(compose()).toContain('widget_show')
    },
  )
})
