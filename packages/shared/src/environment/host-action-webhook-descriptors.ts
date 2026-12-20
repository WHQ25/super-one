import type { HostActionSuperoneToolDescriptor } from './host-action-superone-descriptors'
import { WEBHOOK_VERIFIER_PRESETS } from '../webhook-verifier-presets'
import {
  WEBHOOK_LIST_DESCRIPTION,
  WEBHOOK_APPLY_DESCRIPTION,
  WEBHOOK_DELETE_DESCRIPTION,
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
          description: 'When set, return the Relay URL, verifier config, link and file paths, secret status, targets, and recent deliveries.',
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
          description: 'create links a project directory. update changes host config or the link of an existing webhook.',
        },
        id: {
          type: 'string',
          description: 'Required for update. Webhook id from webhook_list.',
        },
        path: {
          type: 'string',
          description: 'Project-relative directory containing handler.mjs, handler.js, or handler.ts. Required for create. On update, deploys the files at this path, including edits in the same directory.',
        },
        name: {
          type: 'string',
          description: 'Display name stored on the host. Create defaults to the directory name.',
        },
        description: {
          type: 'string',
          description: 'Note stored on the host. An empty string clears it on update.',
        },
        methods: {
          type: 'array',
          items: { type: 'string', enum: ['POST', 'GET', 'PUT', 'PATCH', 'DELETE'] },
          description: 'HTTP methods this endpoint accepts. Create defaults to POST.',
        },
        verifier: {
          type: 'object',
          properties: {
            preset: { type: 'string', enum: [...WEBHOOK_VERIFIER_PRESETS] },
            secretName: { type: 'string' },
            headerName: { type: 'string' },
            prefix: { type: 'string' },
            encoding: { type: 'string', enum: ['hex', 'base64'] },
            toleranceSeconds: { type: 'integer' },
          },
          required: ['preset'],
          additionalProperties: false,
          description: 'Request verification config stored on the host. Built-in presets scaffold verifier.mjs automatically. Secrets and ctx.crypto are only available in verifier mode.',
        },
        secretNames: {
          type: 'array',
          items: { type: 'string' },
          description: 'UPPER_SNAKE_CASE names whose values can be set with secrets or generateSecrets. Stored on the host.',
        },
        targets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string' },
              automationId: { type: 'string' },
              environmentId: { type: 'string' },
              concurrency: { type: 'string', enum: ['skip', 'queue-latest'] },
            },
            required: ['key', 'automationId'],
            additionalProperties: false,
          },
          description: 'Automations this handler may trigger. Optional environmentId routes to another mesh member. concurrency is skip or queue-latest.',
        },
        timeoutMs: {
          type: 'integer',
          description: 'Handler timeout in milliseconds, from 100 to 30000. Create defaults to 10000.',
        },
        cooldownSeconds: {
          type: 'integer',
          description: 'Minimum seconds between accepted requests, from 0 to 86400.',
        },
        enabled: {
          type: 'boolean',
          description: 'Whether this webhook accepts incoming requests. Create defaults to true.',
        },
        secrets: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Secret values for names in secretNames. Stored encrypted. Not written into the directory.',
        },
        generateSecrets: {
          type: 'array',
          items: { type: 'string' },
          description: 'Declared secret names to fill with a generated whsec_ value when no value is stored yet.',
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
          description: 'Webhook ids from webhook_list to unlink. Does not delete the project directory.',
        },
      },
      required: ['ids'],
      additionalProperties: false,
    },
  },
]
