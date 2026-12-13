import type { HostActionSuperoneToolDescriptor } from './host-action-superone-descriptors'
import {
  WEBHOOK_LIST_DESCRIPTION,
  WEBHOOK_APPLY_DESCRIPTION,
  WEBHOOK_DELETE_DESCRIPTION,
  WEBHOOK_TEST_DESCRIPTION,
} from '../superone-tool-descriptions'

export const HOST_ACTION_WEBHOOK_DESCRIPTORS: HostActionSuperoneToolDescriptor[] = [
  {
    name: 'webhook_list',
    description: WEBHOOK_LIST_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'When set, return full detail including Relay URL, secret status, targets, script, and recent deliveries.',
        },
        enabled: {
          type: 'boolean',
          description: 'Filter by enabled state.',
        },
        query: {
          type: 'string',
          description: 'Case-insensitive name or description substring filter.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'webhook_apply',
    description: WEBHOOK_APPLY_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'update'],
          description: 'Create a new global webhook or update an existing one.',
        },
        id: {
          type: 'string',
          description: 'Required for update. Webhook id from webhook_list.',
        },
        name: {
          type: 'string',
          description: 'Display name. Required for create.',
        },
        description: {
          type: 'string',
          description: 'Optional human-readable description.',
        },
        enabled: {
          type: 'boolean',
          description: 'Whether this webhook accepts incoming requests (create defaults to true).',
        },
        methods: {
          type: 'array',
          items: { type: 'string', enum: ['POST', 'GET', 'PUT', 'PATCH', 'DELETE'] },
          description: 'Allowed HTTP methods (defaults to ["POST"]).',
        },
        script: {
          type: 'string',
          description: 'JavaScript/ESM handler exporting default async function handle(req, ctx) or defining function handle(req, ctx). Required for create.',
        },
        secretNames: {
          type: 'array',
          items: { type: 'string' },
          description: 'UPPER_SNAKE_CASE secret names available in ctx.secrets and ctx.crypto.',
        },
        generateSecrets: {
          type: 'array',
          items: { type: 'string' },
          description: 'UPPER_SNAKE_CASE secret names to auto-generate as strong whsec_ values if not yet stored.',
        },
        targets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string', description: 'Route key used by ctx.trigger(key, ...) or declarative triggers.' },
              automationId: { type: 'string', description: 'Target automation id from automation_list.' },
              concurrency: { type: 'string', enum: ['skip', 'queue-latest'] },
            },
            required: ['key', 'automationId'],
            additionalProperties: false,
          },
          description: 'Optional bound automations (cross-project supported) exposed via ctx.targets and addressable by key.',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 100,
          maximum: 30000,
          description: 'Script execution timeout in milliseconds (default 10000).',
        },
        cooldownSeconds: {
          type: 'integer',
          minimum: 0,
          maximum: 86400,
          description: 'Minimum seconds between webhook triggers (0 disables cooldown).',
        },
        rotateHookId: {
          type: 'boolean',
          description: 'Update only: rotate hookId to generate a fresh Relay URL and revoke the previous URL.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'webhook_delete',
    description: WEBHOOK_DELETE_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 20,
          description: 'Webhook ids from webhook_list to permanently delete.',
        },
      },
      required: ['ids'],
      additionalProperties: false,
    },
  },
  {
    name: 'webhook_test',
    description: WEBHOOK_TEST_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        webhookId: {
          type: 'string',
          description: 'Optional existing webhook id from webhook_list to test its saved script, targets, and secrets.',
        },
        script: {
          type: 'string',
          description: 'Draft JavaScript handler to evaluate (required unless webhookId is provided).',
        },
        method: {
          type: 'string',
          enum: ['POST', 'GET', 'PUT', 'PATCH', 'DELETE'],
        },
        path: { type: 'string' },
        query: { type: 'object', additionalProperties: { type: 'string' } },
        headers: { type: 'object', additionalProperties: { type: 'string' } },
        body: { type: 'string' },
        testSecrets: { type: 'object', additionalProperties: { type: 'string' } },
        targets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string' },
              automationId: { type: 'string' },
              concurrency: { type: 'string', enum: ['skip', 'queue-latest'] },
            },
            required: ['key', 'automationId'],
            additionalProperties: false,
          },
        },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 30000 },
      },
      additionalProperties: false,
    },
  },
]
