import type { ChatMessage, ChatMessageContext, ImageAttachment } from '@superone/shared/agent-types'
import { wrapAgentMention } from '@superone/shared/agent-mention-tags'
import { wrapCapabilityMention } from '@superone/shared/capability-prompt-tags'
import { wrapGitMention } from '@superone/shared/git-mention-tags'
import { encodeMcpMentionValue, formatMcpResourceReminder, wrapMcpResourceMention } from '@superone/shared/mcp-app-mentions'
import { wrapPathRefMention } from '@superone/shared/miniapp-prompt-tags'
import { wrapImageEditMention } from '@superone/shared/image-edit-tags'
import { BROWSER_ANNOTATION_CONTEXT_PREFIX, IMAGE_EDIT_CONTEXT_PREFIX } from '@superone/shared/user-message-parts'

/**
 * User messages with every chip a bubble draws, for the desktop and phone
 * stories that show the one shared bubble on both hosts.
 */

const SVG_PHOTO = 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNjAgMTAwIj48cmVjdCB3aWR0aD0iMTYwIiBoZWlnaHQ9IjEwMCIgZmlsbD0iIzM0ZDM5OSIvPjxjaXJjbGUgY3g9IjExNiIgY3k9IjMyIiByPSIxNCIgZmlsbD0iI2ZkZTA0NyIvPjxwYXRoIGQ9Ik0wIDEwMCA1MCA0NWw0MCA0MCAyMC0yMCA1MCAzNXoiIGZpbGw9IiMxNTgwM2QiLz48L3N2Zz4='

export const USER_BUBBLE_PHOTO: ImageAttachment = { id: 'photo', name: 'login-screen.svg', mimeType: 'image/svg+xml', base64: SVG_PHOTO }
export const USER_BUBBLE_PDF: ImageAttachment = { id: 'spec', name: 'auth-spec.pdf', mimeType: 'application/pdf', base64: 'JVBERi0=' }

const MCP_VALUE = encodeMcpMentionValue('figma', 'figma://file/login')

export const USER_BUBBLE_PASTE = Array.from({ length: 14 }, (_, i) => `[auth] ${i + 1} token refresh failed: 401 at session-store.ts:${120 + i}`).join('\n')

const MENTIONS_TEXT = [
  `ultrathink 对比 ${wrapPathRefMention('file', 'src/main/session/session.ts', 'session.ts')} 和 ${wrapPathRefMention('directory', 'src/main/auth/', 'auth')}，`,
  `参考 ${wrapGitMention('issue:github:65', '#65 Login loops after token refresh')} 和 ${wrapMcpResourceMention(MCP_VALUE, 'Login frame')}，`,
  `用 ${wrapCapabilityMention('debug', 'Debug')} 查，派 ${wrapAgentMention('codex-base', 'Codex')} 复核，`,
  '结果放进 <superone-miniapp><appname>Board</appname><appid>board</appid></superone-miniapp>。',
].join('')

const MCP_REMINDER = formatMcpResourceReminder([{ server: 'figma', uri: 'figma://file/login', text: 'Frame "Login" — 375 × 812\nEmail field, password field, Sign in button' }])

export const USER_BUBBLE_CONTEXTS: ChatMessageContext[] = [
  { appId: 'board', appName: 'Board', summary: '3 cards in Doing', content: 'Doing:\n- Fix token refresh\n- Login e2e\n- Release notes', color: '#7c3aed' },
]

export const USER_BUBBLE_SELECTIONS = [
  'src/main/session/session.ts:L120-L122\nconst token = await refresh()\nif (!token) throw new AuthError()\nreturn token',
  'Token refresh fails right after the app wakes from sleep.',
]

/** One message with every chip: mentions of each kind, keywords, a paste, attachments, quotes and contexts. */
export function userBubbleMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'user-bubble',
    role: 'user',
    status: 'complete',
    providerId: 'user',
    createdAt: '2026-10-08T03:00:00.000Z',
    content: [
      { type: 'image', name: USER_BUBBLE_PHOTO.name, id: USER_BUBBLE_PHOTO.id },
      { type: 'document', name: USER_BUBBLE_PDF.name, id: USER_BUBBLE_PDF.id },
      { type: 'text', text: MENTIONS_TEXT + MCP_REMINDER, isPaste: false },
      { type: 'text', text: USER_BUBBLE_PASTE, isPaste: true },
    ],
    attachments: [USER_BUBBLE_PHOTO, USER_BUBBLE_PDF],
    userSelections: USER_BUBBLE_SELECTIONS,
    contexts: USER_BUBBLE_CONTEXTS,
    ...overrides,
  }
}

/** A goal: the bubble shows the objective under a Goal label. */
export function userBubbleGoalMessage(): ChatMessage {
  return userBubbleMessage({ content: [{ type: 'text', text: '/goal ultrathink ship the login flow, ultracode the tests' }], attachments: [], userSelections: [], contexts: [] })
}

/** A message from before pastes were marked: its long run still shows as a paste chip. */
export function userBubbleLegacyPasteMessage(): ChatMessage {
  return userBubbleMessage({ content: [{ type: 'text', text: `看下这段日志\n${USER_BUBBLE_PASTE}` }], attachments: [], userSelections: [], contexts: [] })
}

export const USER_BUBBLE_ANNOTATIONS: ChatMessageContext[] = [
  {
    appId: `${BROWSER_ANNOTATION_CONTEXT_PREFIX}a1`,
    appName: 'Sign in · Acme',
    summary: 'The button sits too close to the password field',
    content: '<browser_annotation>\nPage: Sign in · Acme\nElement: form > button.primary\nComment: The button sits too close to the password field\n</browser_annotation>',
  },
  {
    appId: `${BROWSER_ANNOTATION_CONTEXT_PREFIX}a2`,
    appName: 'Sign in · Acme',
    summary: '',
    content: '<browser_annotation>\nPage: Sign in · Acme\nRegion: a marked rectangular area of the page\n</browser_annotation>',
  },
]

/** An AI image edit as an older message sent it: one context per change, the instruction one of them, their contents in order being the request the agent read. */
export const USER_BUBBLE_IMAGE_EDITS: ChatMessageContext[] = [
  {
    appId: `${IMAGE_EDIT_CONTEXT_PREFIX}move:e1:0`,
    appName: 'street.jpg',
    summary: 'Move Buildings',
    content: '<image_edit>\nEdit "street.jpg" (1024×1536 px). Change only what is described below and keep everything else exactly as it is.\nThe original file is at /Users/me/Pictures/street.jpg. When you call an image tool, pass the original as its first reference image.\n\nTarget 1: "Buildings" at [40, 30, 840, 830] (0.039, 0.020, 0.820, 0.540)\n- Move it 420 px right and 610 px down, so its centre lands at (860, 1040).',
  },
  {
    appId: `${IMAGE_EDIT_CONTEXT_PREFIX}remove:e1:1`,
    appName: 'street.jpg',
    summary: 'Remove Vending Machines Next to the Ramen Shop Entrance',
    content: 'Target 2: "Vending Machines Next to the Ramen Shop Entrance" at [36, 800, 220, 1030] (0.035, 0.521, 0.215, 0.671)\n- Remove it and fill the area so it matches the surroundings.',
  },
  {
    appId: `${IMAGE_EDIT_CONTEXT_PREFIX}mask:e1:2`,
    appName: 'street.jpg',
    summary: 'Masked Area',
    content: 'Mask: "street-ai-mask.png" is the same size as the original. White is the area to change; black must stay untouched. It is tinted red in "street-ai-guide.png". Changes may also touch the masked area; apply the instruction there.',
  },
  {
    appId: `${IMAGE_EDIT_CONTEXT_PREFIX}instruction:e1:3`,
    appName: 'street.jpg',
    summary: 'Make it a clear night with fewer people',
    content: 'Instruction: Make it a clear night with fewer people\n</image_edit>',
  },
]

/**
 * An AI image edit as the chat input sends it: the original first, then the prompt with each
 * change as an inline chip, drawn from the context that carried it.
 */
export function userBubbleImageEditMessage(): ChatMessage {
  const [move, remove, mask] = USER_BUBBLE_IMAGE_EDITS
  const tag = (context: ChatMessageContext, name: string) => wrapImageEditMention(context.appId, name)
  return userBubbleMessage({
    content: [
      { type: 'image', name: USER_BUBBLE_PHOTO.name, id: USER_BUBBLE_PHOTO.id },
      { type: 'text', text: `${tag(move!, 'target 1')} 挪到路口，${tag(remove!, 'target 2')} 去掉，${tag(mask!, 'the masked area')} 改成晴朗的夜景，人少一点`, isPaste: false },
    ],
    attachments: [USER_BUBBLE_PHOTO],
    userSelections: [],
    contexts: [move!, remove!, { ...mask!, content: `${mask!.content}\n</image_edit>` }],
  })
}

/** Sent with no prompt: chips only, no empty bubble. Pass the contexts and quotes it carries. */
export function userBubbleChipsOnlyMessage(overrides: Partial<ChatMessage>): ChatMessage {
  return userBubbleMessage({ content: [], attachments: [], userSelections: [], contexts: [], ...overrides })
}
