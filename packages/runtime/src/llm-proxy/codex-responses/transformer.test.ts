import { afterEach, describe, it, expect, vi } from 'vitest'
import { CodexResponsesTransformer } from './transformer'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function sseResponse(blocks: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const block of blocks) controller.enqueue(encoder.encode(block))
      controller.close()
    },
  })
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
}

describe('CodexResponsesTransformer (@musistudio endpoint surface)', () => {
  const transformer = new CodexResponsesTransformer()

  it('declares the /responses endpoint', () => {
    expect(transformer.name).toBe('codex-responses')
    expect(transformer.endPoint).toBe('/responses')
  })

  it('transformRequestOut converts a Responses request into a chat request', async () => {
    const chat = await transformer.transformRequestOut({
      model: 'kimi,kimi-k2',
      instructions: 'Be concise.',
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hi' }] }],
    })
    expect(chat.input).toBeUndefined()
    const messages = chat.messages as Record<string, unknown>[]
    expect(messages[0].role).toBe('system')
    expect(messages[1].role).toBe('user')
    expect(messages[1].content).toBe('hi')
  })

  it('flattens namespace tools and reports only conversion counts', async () => {
    const summaries: unknown[] = []
    const transformer = new CodexResponsesTransformer()
    transformer.onToolSummary = (summary) => summaries.push(summary)
    const chat = await transformer.transformRequestOut({
      model: 'kimi,kimi-k2',
      tools: [
        { type: 'function', name: 'exec_command', description: 'run', parameters: { type: 'object' } },
        { type: 'namespace', name: 'mcp__superone', tools: [
          { type: 'function', name: 'session_rename', description: 'rename', strict: false, parameters: { type: 'object' } },
        ] },
        { type: 'web_search' },
      ],
    })
    expect(chat.tools).toEqual([
      { type: 'function', function: { name: 'exec_command', description: 'run', parameters: { type: 'object' } } },
      { type: 'function', function: { name: 'mcp__superone__session_rename', description: 'rename', parameters: { type: 'object' }, strict: false } },
    ])
    expect(summaries).toEqual([{
      input: { total: 3, function: 1, namespace: 1, namespaced: 1, other: 1, superone: 1 },
      output: { total: 2, function: 2, namespace: 0, namespaced: 0, other: 0, superone: 1 },
    }])
  })

  it('restores the Codex namespace on JSON and streamed tool calls', async () => {
    const context = { req: { body: { tools: [
      { type: 'namespace', name: 'mcp__Obsidian_Link_MCP', tools: [{ type: 'function', name: 'read_note' }] },
    ] } } }
    const json = await transformer.transformResponseIn(jsonResponse({
      id: 'c1', model: 'm',
      choices: [{ message: { role: 'assistant', content: null, tool_calls: [
        { id: 'call_1', type: 'function', function: { name: 'mcp__Obsidian_Link_MCP__read_note', arguments: '{}' } },
      ] }, finish_reason: 'tool_calls' }],
    }), context)
    const call = ((await json.json() as { output: Record<string, unknown>[] }).output).find((o) => o.type === 'function_call')
    expect(call).toMatchObject({ name: 'read_note', namespace: 'mcp__Obsidian_Link_MCP', call_id: 'call_1' })

    const stream = await transformer.transformResponseIn(sseResponse([
      `data: ${JSON.stringify({ id: 'c2', model: 'm', choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_2', function: { name: 'mcp__Obsidian_Link_MCP__read_note', arguments: '' } }] } }] })}\n\n`,
      `data: ${JSON.stringify({ id: 'c2', model: 'm', choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{}' } }] } }] })}\n\n`,
      `data: ${JSON.stringify({ id: 'c2', model: 'm', choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
      'data: [DONE]\n\n',
    ]), context)
    const items = (await stream.text())
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)))
      .filter((data) => data.type === 'response.output_item.added' || data.type === 'response.output_item.done')
      .map((data) => data.item)
      .filter((item) => item.type === 'function_call')
    expect(items).toHaveLength(2)
    for (const item of items) expect(item).toMatchObject({ name: 'read_note', namespace: 'mcp__Obsidian_Link_MCP' })
  })

  it('leaves tool names unchanged without a request context', async () => {
    const out = await transformer.transformResponseIn(jsonResponse({
      id: 'c3', model: 'm',
      choices: [{ message: { role: 'assistant', content: null, tool_calls: [
        { id: 'call_3', type: 'function', function: { name: 'exec_command', arguments: '{}' } },
      ] }, finish_reason: 'tool_calls' }],
    }))
    const call = ((await out.json() as { output: Record<string, unknown>[] }).output).find((o) => o.type === 'function_call')
    expect(call).toMatchObject({ name: 'exec_command' })
    expect(call).not.toHaveProperty('namespace')
  })

  it('transformResponseIn maps a JSON chat completion into a Responses object', async () => {
    const upstream = jsonResponse({
      id: 'chatcmpl_1',
      model: 'kimi-k2',
      choices: [{ message: { role: 'assistant', content: 'Hello there' }, finish_reason: 'stop' }],
    })
    const out = await transformer.transformResponseIn(upstream)
    const body = await out.json() as Record<string, unknown>
    expect(body.object).toBe('response')
    expect(body.status).toBe('completed')
    const message = (body.output as Record<string, unknown>[]).find((o) => o.type === 'message') as Record<string, unknown>
    expect((message.content as Record<string, unknown>[])[0].text).toBe('Hello there')
  })

  it('transformResponseIn maps an error JSON into a Responses error shape', async () => {
    const upstream = jsonResponse({ error: { message: 'bad key', type: 'invalid_request_error' } }, 401)
    const out = await transformer.transformResponseIn(upstream)
    expect(out.status).toBe(401)
    const body = await out.json() as { error: Record<string, unknown> }
    expect(body.error.message).toBe('bad key')
    expect(body.error.type).toBe('invalid_request_error')
  })

  it('transformResponseIn converts a chat SSE stream into Responses SSE', async () => {
    const upstream = sseResponse([
      `data: ${JSON.stringify({ id: 'c1', model: 'm', choices: [{ delta: { content: 'Hi' } }] })}\n\n`,
      `data: ${JSON.stringify({ id: 'c1', model: 'm', choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
      'data: [DONE]\n\n',
    ])
    const out = await transformer.transformResponseIn(upstream)
    expect(out.headers.get('content-type')).toContain('text/event-stream')
    const text = await out.text()
    expect(text).toContain('event: response.created')
    expect(text).toContain('event: response.output_text.delta')
    expect(text).toContain('event: response.completed')
    expect(text).toContain('"delta":"Hi"')
  })
})

describe('CodexResponsesTransformer.forward (in-process proxy)', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('restores namespaced tool calls from the forwarded request', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      id: 'c4', model: 'm',
      choices: [{ message: { role: 'assistant', content: null, tool_calls: [
        { id: 'call_4', type: 'function', function: { name: 'mcp__superone__session_rename', arguments: '{}' } },
      ] }, finish_reason: 'tool_calls' }],
    }))
    vi.stubGlobal('fetch', fetchMock)
    const transformer = new CodexResponsesTransformer({ apiBaseUrl: 'http://upstream.test/v1/chat/completions', apiKey: 'k', providerName: 'kimi' })
    const out = await transformer.forward(new Request('http://127.0.0.1/responses', {
      method: 'POST',
      body: JSON.stringify({
        model: 'kimi,m',
        input: [{ role: 'user', content: [{ type: 'input_text', text: 'hi' }] }],
        tools: [{ type: 'namespace', name: 'mcp__superone', tools: [{ type: 'function', name: 'session_rename', parameters: { type: 'object' } }] }],
      }),
    }))
    const sent = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)
    expect(sent.model).toBe('m')
    expect(sent.tools[0].function.name).toBe('mcp__superone__session_rename')
    const call = ((await out.json() as { output: Record<string, unknown>[] }).output).find((o) => o.type === 'function_call')
    expect(call).toMatchObject({ name: 'session_rename', namespace: 'mcp__superone', call_id: 'call_4' })
  })
})
