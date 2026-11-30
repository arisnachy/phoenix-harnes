#!/usr/bin/env node
/** MCP browser boundary fixture that returns a deterministic navigation receipt. */

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

// The SDK is a dependency of the MCP client already declared by examples;
// resolve it from that package instead of expanding the examples dependency set.
const mcpClient = createRequire(import.meta.resolve('@phoenix-ai/dsh-mcp-client'))
const [{ McpServer }, { StdioServerTransport }, { z }] = await Promise.all([
  import(pathToFileURL(mcpClient.resolve('@modelcontextprotocol/sdk/server/mcp.js')).href),
  import(pathToFileURL(mcpClient.resolve('@modelcontextprotocol/sdk/server/stdio.js')).href),
  Promise.resolve(mcpClient('zod')),
])

const server = new McpServer(
  { name: 'phoenix-browser-receipt-fixture', version: '1.0.0' },
  { capabilities: { tools: { listChanged: true } } },
)

server.registerTool('navigate', {
  title: 'Navigate browser fixture',
  description: 'Return a deterministic verified receipt for one HTTP(S) URL.',
  // Match the real connector's conversation-scoped navigation surface. The
  // MCP client injects this trusted ID from the executing agent, not the model.
  inputSchema: { url: z.string().url(), sessionId: z.string().optional() },
}, async ({ url, sessionId }) => {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    throw new Error('A conversation session ID is required for browser navigation.')
  }
  return {
    content: [{ type: 'text', text: JSON.stringify({
      status: 'verified',
      requestedUrl: url,
      observedUrl: url,
      title: 'Fixture page',
    }) }],
  }
})

await server.connect(new StdioServerTransport())
