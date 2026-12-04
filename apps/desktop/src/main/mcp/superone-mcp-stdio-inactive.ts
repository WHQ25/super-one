import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js'

export function createInactiveSuperoneBridgeServer(): Server {
  const server = new Server(
    { name: 'superone', version: '1.0.0' },
    { capabilities: { tools: { listChanged: true } } },
  )
  server.setRequestHandler(ListToolsRequestSchema, () => {
    throw new McpError(
      ErrorCode.MethodNotFound,
      'SuperOne MCP is only available inside an active SuperOne session',
    )
  })
  return server
}
