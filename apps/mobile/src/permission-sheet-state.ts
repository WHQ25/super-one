import {
  CONFIG_APPLY_FIELD,
  VIDEO_GEN_PARAMS_FIELD,
  type ElicitationFormField,
  type PermissionRequest,
} from '@superone/shared/agent-types'
import { schemaFormForResourceHost, type SchemaForm, type SchemaFormField } from '@superone/shared/schema-form'
import { buildCollaborationFormAnswers } from './collaboration-state'

export type PermissionSheetItem = {
  title: string
  subtitle?: string
  warning?: boolean
  /** The title is fixed copy (a field label) to translate, not user content. */
  label?: boolean
}

export type PermissionSheetPresentation = {
  title: string
  description?: string
  approveLabel: string
  denyLabel: string
  alwaysLabel?: string
  /** A second remember choice with a shorter lifetime (terminal command rules). */
  sessionLabel?: string
  items: PermissionSheetItem[]
  destructive?: boolean
}

function valueLabel(value: unknown, secret = false): string {
  if (secret && value) return '••••••••'
  if (value === undefined) return 'Default'
  if (value === null) return 'None'
  if (typeof value === 'string') return value || 'Empty'
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function genericToolName(toolName: string): string {
  return toolName.replace(/^mcp__[^_]+__/, '').replace(/[_-]+/g, ' ').trim() || 'tool'
}

function suggestionDestination(value: unknown): string {
  const destinations: Record<string, string> = {
    session: 'this session',
    localSettings: 'this folder',
    projectSettings: 'this project',
    userSettings: 'all projects',
    cliArg: 'the CLI',
  }
  return destinations[String(value ?? 'session')] ?? String(value)
}

export function permissionSuggestionLabel(suggestion: Record<string, unknown>): string {
  switch (suggestion.type) {
    case 'setMode':
      return `Switch to ${String(suggestion.mode ?? 'the suggested mode')}`
    case 'addDirectories': {
      const directories = Array.isArray(suggestion.directories) ? suggestion.directories.join(', ') : ''
      return `Allow access to ${directories || 'the suggested directories'} for ${suggestionDestination(suggestion.destination)}`
    }
    case 'addRules': {
      const rules = Array.isArray(suggestion.rules)
        ? suggestion.rules.map((rule) => {
          if (!rule || typeof rule !== 'object') return String(rule)
          const value = rule as Record<string, unknown>
          return value.ruleContent ? `${String(value.toolName ?? '')} (${String(value.ruleContent)})` : String(value.toolName ?? '')
        }).filter(Boolean).join(', ')
        : ''
      return `Allow ${rules || 'the suggested rules'} for ${suggestionDestination(suggestion.destination)}`
    }
    default:
      return valueLabel(suggestion)
  }
}

export function permissionSheetPresentation(request: PermissionRequest): PermissionSheetPresentation {
  const presentation = permissionSheetDetails(request)
  return request.requiresHumanApproval ? { ...presentation, alwaysLabel: undefined, sessionLabel: undefined } : presentation
}

function permissionSheetDetails(request: PermissionRequest): PermissionSheetPresentation {
  switch (request.requestKind) {
    case 'input_request':
      return { title: request.inputRequest?.title ?? request.message ?? 'Input requested', description: request.inputRequest?.description, approveLabel: request.inputRequest?.submitLabel ?? 'Submit', denyLabel: 'Cancel', items: [] }
    case 'mcp_elicitation':
      return {
        title: request.message || `Allow ${request.serverLabel || request.serverName || genericToolName(request.toolName)}?`,
        description: request.subtitle || 'The connected tool needs more information before it can continue.',
        approveLabel: 'Continue',
        denyLabel: 'Decline',
        // A remembered answer belongs to an approval, never to a form's input.
        alwaysLabel: request.supportsAlwaysPersist && !permissionSchemaForm(request) ? 'Continue & remember' : undefined,
        items: [],
      }
    case 'video_gen_confirm': {
      const payload = request.videoGenConfirm
      return {
        title: 'Create this video?',
        description: payload?.params.prompt || 'Review the generation settings before starting.',
        approveLabel: 'Generate video',
        denyLabel: 'Cancel',
        items: payload ? [
          { title: `${payload.params.provider} · ${payload.params.model}`, subtitle: 'Provider and model' },
          { title: `${payload.params.aspectRatio} · ${payload.params.resolution}`, subtitle: 'Frame' },
          { title: `${payload.params.duration}s${payload.params.fps ? ` · ${payload.params.fps} fps` : ''}`, subtitle: 'Duration' },
        ] : [],
      }
    }
    case 'config_confirm': {
      const payload = request.configConfirm
      const resource = payload?.resource
      const fields = [...(payload?.fields ?? []), ...(resource?.fields ?? [])]
      const operation = resource?.operation
      return {
        title: resource
          ? `${operation === 'delete' ? 'Delete' : operation === 'create' ? 'Create' : 'Update'} ${resource.title}?`
          : 'Apply these settings?',
        description: resource?.subtitle || 'Review the proposed configuration before applying it.',
        approveLabel: operation === 'delete' ? 'Delete' : 'Apply',
        denyLabel: 'Cancel',
        destructive: operation === 'delete',
        items: fields.map((field) => ({
          title: field.label,
          subtitle: `${valueLabel(field.currentValue, field.secret)} → ${valueLabel(field.proposedValue, field.secret)}`,
        })),
      }
    }
    case 'session_agents_confirm': {
      const payload = request.sessionAgentsConfirm
      return {
        title: 'Approve collaboration?',
        description: 'These agents or linked sessions will join the current task.',
        approveLabel: `Approve ${payload?.launches.length ?? 0} launch${payload?.launches.length === 1 ? '' : 'es'}`,
        denyLabel: 'Deny',
        items: [],
      }
    }
    case 'computer_use_grant': {
      const grant = request.computerUseGrant
      const app = grant?.app || String(request.input.app || 'this app')
      // Fixed title per kind — the subject goes into the item list so a long app name
      // never wraps the sheet header.
      return {
        title: 'Allow app control?',
        description: 'Computer Use can observe and interact with this desktop app for the current session.',
        approveLabel: 'Allow',
        denyLabel: 'Deny',
        alwaysLabel: request.allowAlwaysAllow ? 'Always allow' : undefined,
        items: [
          { title: app, subtitle: grant?.bundleId || 'Application' },
          { title: grant?.toolName || request.toolName, subtitle: 'Requested by' },
        ],
      }
    }
    case 'session_cleanup_confirm': {
      const sessions = request.sessionCleanupConfirm?.sessions ?? []
      return {
        title: `Permanently delete ${sessions.length} session${sessions.length === 1 ? '' : 's'}?`,
        description: 'Deleted sessions and their stored transcripts cannot be recovered.',
        approveLabel: 'Delete permanently',
        denyLabel: 'Keep sessions',
        destructive: true,
        items: sessions.map((session) => ({
          title: session.title || 'Untitled',
          subtitle: [session.harness, session.messageCount === undefined ? undefined : `${session.messageCount} messages`]
            .filter(Boolean)
            .join(' · '),
          warning: true,
        })),
      }
    }
    case 'automation_confirm': {
      const payload = request.automationConfirm
      const operation = payload?.operation ?? 'update'
      const count = payload?.items.length ?? 0
      return {
        title: `${operation === 'delete' ? 'Delete' : operation === 'create' ? 'Create' : 'Update'} ${count} automation${count === 1 ? '' : 's'}?`,
        description: operation === 'delete'
          ? 'The selected schedules will stop running.'
          : 'Review the schedule and agent configuration before saving.',
        approveLabel: operation === 'delete' ? 'Delete' : 'Save automation',
        denyLabel: 'Cancel',
        destructive: operation === 'delete',
        items: (payload?.items ?? []).map((item) => ({
          title: item.name,
          subtitle: [item.scheduleSummary, item.agent?.type || item.agentType, item.promptPreview]
            .filter(Boolean)
            .join(' · '),
        })),
      }
    }
    case 'webhook_confirm': {
      const payload = request.webhookConfirm
      const operation = payload?.operation ?? 'update'
      const count = payload?.items.length ?? 0
      return {
        title: `${operation === 'delete' ? 'Delete' : operation === 'create' ? 'Create' : 'Update'} ${count} webhook${count === 1 ? '' : 's'}?`,
        description: operation === 'delete'
          ? 'The selected webhooks will stop receiving requests.'
          : 'Review the webhook configuration before saving.',
        approveLabel: operation === 'delete' ? 'Delete' : 'Save webhook',
        denyLabel: 'Cancel',
        destructive: operation === 'delete',
        items: (payload?.items ?? []).map((item) => ({
          title: item.name,
          subtitle: [item.methods?.join(', '), item.sourcePath || item.description]
            .filter(Boolean)
            .join(' · '),
        })),
      }
    }
    case 'bot_confirm': {
      const payload = request.botConfirm
      const operation = payload?.operation ?? 'update'
      const widenings = new Set(payload?.widenings ?? [])
      const subject = payload?.bots[0]
      return {
        title: operation === 'delete' ? 'Delete bots?' : operation === 'create' ? 'Create bot?' : 'Update bot?',
        description: operation === 'delete'
          ? 'Their sessions are removed and their home folders move to the trash.'
          : widenings.size
            ? 'This change lets the bot reach more than before. Review the highlighted rows.'
            : 'Review the bot before saving.',
        approveLabel: operation === 'delete' ? 'Delete' : 'Save bot',
        denyLabel: 'Cancel',
        destructive: operation === 'delete',
        items: operation === 'delete'
          ? (payload?.bots ?? []).map((bot) => ({ title: bot.spec.name, subtitle: bot.spec.description }))
          : operation === 'update'
            ? (payload?.changes ?? []).map((change) => ({
              title: change.field,
              label: true,
              subtitle: `${change.from || '—'} → ${change.to || '—'}`,
              warning: (change.field === 'projects' && widenings.has('projects'))
                || (change.field === 'computer' && widenings.has('computer'))
                || (change.field === 'permissionMode' && widenings.has('permissionMode')),
            }))
            : subject
              ? [
                  { title: subject.spec.name, subtitle: [subject.spec.runtime.harnessId, subject.spec.description].join(' · ') },
                  ...(subject.spec.projects ?? []).map((project) => ({ title: project.path, subtitle: project.remote, warning: widenings.has('projects') })),
                ]
              : [],
      }
    }
    case 'webmcp_trust_confirm': {
      const payload = request.webmcpTrustConfirm
      const origin = payload?.origin || String(request.input.origin || 'this site')
      return {
        title: payload?.reason === 'tool_changed' ? 'Review changed site tools?' : 'Trust site tools?',
        description: `${origin} — tool names and descriptions are supplied by the page. Calls still use normal agent permissions.`,
        approveLabel: 'Trust',
        alwaysLabel: 'Always trust',
        denyLabel: 'Deny',
        items: (payload?.tools ?? []).map((tool) => ({
          title: tool.title || tool.name,
          subtitle: tool.description || (tool.annotations.readOnlyHint === true ? 'Page claims read-only' : 'May change data'),
          warning: tool.changed || tool.annotations.readOnlyHint === false,
        })),
      }
    }
    case 'device_control_confirm': {
      const device = String(request.input.device || 'this device')
      const platform = typeof request.input.platform === 'string' ? request.input.platform : undefined
      const reason = typeof request.input.description === 'string' ? request.input.description : undefined
      const note = typeof request.input.note === 'string' ? request.input.note : undefined
      // `request.message` is the desktop's one-line question with the device and reason
      // folded in; on a phone that wraps to three lines, so the title stays fixed and
      // the device / reason render in the body.
      return {
        title: 'Allow device control?',
        description: [reason || 'SuperOne can observe and interact with this device for the current session.', note].filter(Boolean).join(' '),
        approveLabel: 'Allow',
        alwaysLabel: request.allowAlwaysAllow ? 'Always allow' : undefined,
        denyLabel: 'Deny',
        items: [
          { title: device, subtitle: platform || 'Device', warning: Boolean(note) },
        ],
      }
    }
    case 'mesh_confirmation': {
      const member = typeof request.input.member === 'string' ? request.input.member : undefined
      return {
        title: 'Confirm for another device?',
        description: request.message || 'Another device in your mesh is waiting for this confirmation.',
        approveLabel: 'Allow',
        denyLabel: 'Deny',
        items: member ? [{ title: member, subtitle: 'Device' }] : [],
      }
    }
    case 'terminal_command_confirm': {
      const action = request.input.action === 'attach' ? 'attach' : request.input.action === 'close' ? 'close' : 'run'
      const command = String(request.input.command || '')
      const cwd = typeof request.input.cwd === 'string' ? request.input.cwd : undefined
      const reason = typeof request.input.description === 'string' ? request.input.description : undefined
      const rule = typeof request.input.rule === 'string' ? request.input.rule : undefined
      // A command routed to another mesh member names where it runs.
      const host = typeof request.input.host === 'string' && request.input.host ? request.input.host : undefined
      const on = host ? ` on ${host}` : ''
      // Mirrors the desktop prompt: the command is the subject, so it lives in the
      // item list, and the regex rule can be kept for this session or for the project.
      return {
        title: action === 'attach' ? `Attach to running command${on}?` : action === 'close' ? 'Close terminal tab?' : `Run in a terminal tab${on}?`,
        description: [
          reason,
          action === 'close'
            ? 'The tab was opened by you; the agent wants to close it.'
            : 'The agent controls the tab only while this command runs.',
          rule && request.allowAlwaysAllow ? `Remembering keeps the rule ${rule} (a regular expression over the command) for this session or for this project.` : undefined,
        ].filter(Boolean).join(' '),
        approveLabel: 'Allow',
        alwaysLabel: request.allowAlwaysAllow ? 'Always allow' : undefined,
        sessionLabel: request.allowAlwaysAllow ? 'Allow for session' : undefined,
        denyLabel: 'Deny',
        items: [{ title: command, subtitle: cwd || 'Terminal' }],
      }
    }
    default:
      return {
        title: `Allow ${genericToolName(request.toolName)}?`,
        description: request.decisionReason || request.blockedPath,
        approveLabel: 'Allow',
        denyLabel: 'Deny',
        alwaysLabel: request.allowAlwaysAllow ? 'Always allow' : undefined,
        items: [],
      }
  }
}

/**
 * The form an elicitation asks for. Desktops that predate `schemaForm` send only
 * the flat legacy list, which maps onto the same model so one renderer serves both.
 */
export function permissionSchemaForm(request: Pick<PermissionRequest, 'schemaForm' | 'elicitationForm'>): SchemaForm | undefined {
  if (request.schemaForm) return schemaFormForResourceHost(request.schemaForm, false)
  if (!request.elicitationForm?.length) return undefined
  return { supported: true, fields: request.elicitationForm.map(legacySchemaFormField) }
}

function legacySchemaFormField(field: ElicitationFormField): SchemaFormField {
  const base = { name: field.name, label: field.label, required: field.required, ...(field.description ? { description: field.description } : {}) }
  const def = field.defaultValue
  switch (field.type) {
    case 'enum': return { ...base, kind: 'select', options: (field.enumOptions ?? []).map((value) => ({ value, label: value })), ...(typeof def === 'string' ? { default: def } : {}) }
    case 'number': return { ...base, kind: 'number', integer: false, ...(typeof def === 'number' ? { default: def } : {}) }
    case 'boolean': return { ...base, kind: 'boolean', ...(typeof def === 'boolean' ? { default: def } : {}) }
    case 'string': return { ...base, kind: 'text', ...(typeof def === 'string' ? { default: def } : {}) }
  }
}

export function defaultPermissionFormAnswers(request: PermissionRequest): Record<string, unknown> | undefined {
  switch (request.requestKind) {
    case 'video_gen_confirm':
      return request.videoGenConfirm
        ? { [VIDEO_GEN_PARAMS_FIELD]: JSON.stringify(request.videoGenConfirm.params) }
        : undefined
    case 'config_confirm': {
      const payload = request.configConfirm
      if (!payload) return undefined
      const fields = [...(payload.fields ?? []), ...(payload.resource?.fields ?? [])]
      return { [CONFIG_APPLY_FIELD]: JSON.stringify(Object.fromEntries(fields.map((field) => [field.key, field.proposedValue]))) }
    }
    case 'session_agents_confirm':
      return request.sessionAgentsConfirm
        ? buildCollaborationFormAnswers(request.sessionAgentsConfirm)
        : undefined
    default:
      return undefined
  }
}
