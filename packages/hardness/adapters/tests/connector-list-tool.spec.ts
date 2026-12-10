import { describe, expect, it, vi } from 'vitest'
import type { AuthorizationEntry, AuthorizationTelemetry } from '@phoenix-ai/dsh-authorization'
import type { McpConnectorEntry } from '@phoenix-ai/dsh-mcp-connector-registry'
import { credentialKey } from '@phoenix-ai/dsh-credentials'
import { createConnectorListTool } from '../src/connector-list-tool.ts'

function service(overrides: Partial<{
  list: () => readonly AuthorizationEntry[]
  inspect: (key: never) => Promise<AuthorizationTelemetry | undefined>
}> = {}) {
  return {
    list: overrides.list ?? (() => [{
      key: credentialKey('authorization-google', 'account'),
      label: 'Google Workspace',
      methods: [{ id: 'oauth', label: 'Sign in with Google' }],
      inFlight: false,
      connectors: [{
        id: 'gmail',
        name: 'Gmail',
        description: 'Mail',
        category: 'Communication',
        accessible: true,
        enabled: true,
        installed: true,
        callable: false,
      }],
      disconnectable: true as const,
    }]),
    inspect: overrides.inspect ?? (async () => ({
      kind: 'account' as const,
      provider: 'google',
      email: 'private@example.com',
      connectors: [{
        id: 'drive',
        name: 'Google Drive',
        description: 'Files',
        category: 'Productivity',
        accessible: true,
        enabled: true,
        installed: true,
        callable: true,
      }],
    })),
  }
}

describe('connector_list tool', () => {
  it('projects connected services without leaking account identity or credential fields', async () => {
    const tool = createConnectorListTool(service())
    const result = await tool.execute({}, {
      signal: new AbortController().signal,
    } as never)

    expect(result).toEqual({
      kind: 'connector_list',
      connectors: [{
        id: 'authorization-google/account',
        label: 'Google Workspace',
        methods: [{ id: 'oauth', label: 'Sign in with Google' }],
        status: 'connected',
        recommended_action: 'use',
        in_flight: false,
        disconnectable: true,
        services: [{
          id: 'drive',
          name: 'Google Drive',
          description: 'Files',
          category: 'Productivity',
          accessible: true,
          enabled: true,
          installed: true,
          callable: true,
        }],
      }],
    })
    expect(JSON.stringify(result)).not.toContain('private@example.com')
  })

  it('distinguishes an inspectable disconnected flow from a provider without telemetry', async () => {
    const tool = createConnectorListTool(service({ inspect: vi.fn(async () => undefined) }))
    await expect(tool.execute({}, {} as never)).resolves.toMatchObject({
      connectors: [{
        status: 'not-connected',
        recommended_action: 'connect-or-reconnect',
        services: [{ id: 'gmail', name: 'Gmail', callable: false }],
      }],
    })

    const unknown = createConnectorListTool(service({ inspect: vi.fn(async () => { throw new Error('offline') }) }))
    await expect(unknown.execute({}, {} as never)).resolves.toMatchObject({
      connectors: [{
        status: 'unknown',
        recommended_action: 'inspect',
        services: [{ id: 'gmail', name: 'Gmail', callable: false }],
      }],
    })
  })

  it('returns an empty inventory when no authorization flows are registered', async () => {
    const tool = createConnectorListTool(service({ list: () => [] }))
    await expect(tool.execute({}, {} as never)).resolves.toEqual({ kind: 'connector_list', connectors: [] })
    const snapshot = await tool.execute({ target: 'mcp' }, {} as never)
    expect(tool.output.presentationMeta?.({ target: 'mcp' }, snapshot as never)).toMatchObject({
      artifact: { data: {
        visualType: 'metrics', metrics: [{ label: 'Registro MCP del Host', value: 'No disponible' }],
      } },
    })
  })

  it('merges ready and unavailable MCP state without exposing configuration', async () => {
    const entries: readonly McpConnectorEntry[] = [
      {
        serverName: 'github',
        transport: 'streamable-http',
        status: 'ready',
        toolNames: ['issues'],
      },
      {
        serverName: 'local',
        transport: 'stdio',
        status: 'disconnected',
        reasonCode: 'connection-lost',
        toolNames: ['files'],
      },
      {
        serverName: 'private',
        transport: 'streamable-http',
        status: 'auth-required',
        reasonCode: 'authorization-required',
        toolNames: [],
      },
    ]
    const tool = createConnectorListTool(undefined, { list: () => entries })
    const result = await tool.execute({}, {} as never)

    expect(result).toEqual({
      kind: 'connector_list',
      connectors: [
        {
          kind: 'mcp',
          id: 'mcp:github',
          label: 'MCP github',
          methods: [],
          status: 'ready',
          recommended_action: 'use',
          in_flight: false,
          services: [],
          transport: 'streamable-http',
          tools: ['issues'],
        },
        {
          kind: 'mcp',
          id: 'mcp:local',
          label: 'MCP local',
          methods: [],
          status: 'disconnected',
          recommended_action: 'repair',
          in_flight: false,
          services: [],
          transport: 'stdio',
          tools: ['files'],
          reason_code: 'connection-lost',
        },
        {
          kind: 'mcp',
          id: 'mcp:private',
          label: 'MCP private',
          methods: [],
          status: 'auth-required',
          recommended_action: 'connect-or-reconnect',
          in_flight: false,
          services: [],
          transport: 'streamable-http',
          tools: [],
          reason_code: 'authorization-required',
        },
      ],
    })
    expect(tool.output.presentationMeta?.({}, result as never)).toEqual({})
    const meta = tool.output.presentationMeta?.({ target: 'mcp' }, result as never)
    expect(meta).toMatchObject({
      artifact: {
        title: 'Estado real de conectores MCP',
        data: {
          visualType: 'table',
          columns: ['Conector', 'Estado', 'Herramientas', 'Diagnóstico'],
          rows: [
            ['MCP github', 'ready', 1, 'Sin error reportado'],
            ['MCP local', 'disconnected', 1, 'connection-lost'],
            ['MCP private', 'auth-required', 0, 'authorization-required'],
          ],
        },
      },
    })
    const rendered = JSON.stringify(result)
    const emptyMcp = createConnectorListTool(undefined, { list: () => [] })
    const emptyInventory = await emptyMcp.execute({ target: 'mcp' }, {} as never)
    expect(emptyMcp.output.presentationMeta?.({ target: 'mcp' }, emptyInventory as never))
      .toMatchObject({ artifact: { data: {
        visualType: 'metrics', metrics: [{ label: 'MCP observados en esta sesión', value: 0 }],
      } } })
    expect(rendered).not.toContain('https://')
    expect(rendered).not.toContain('Authorization')
    expect(rendered).not.toContain('token')
  })

  it('maps starting and failed MCP lifecycle states to bounded wait or repair', async () => {
    const tool = createConnectorListTool(undefined, {
      list: () => [
        {
          serverName: 'warming',
          transport: 'streamable-http',
          status: 'starting',
          toolNames: [],
        },
        {
          serverName: 'broken',
          transport: 'stdio',
          status: 'failed',
          reasonCode: 'retry-exhausted',
          toolNames: [],
        },
      ],
    })

    await expect(tool.execute({}, {} as never)).resolves.toMatchObject({
      connectors: [
        { id: 'mcp:warming', status: 'starting', recommended_action: 'wait' },
        { id: 'mcp:broken', status: 'failed', recommended_action: 'repair' },
      ],
    })
  })


  it('marks only the requested connector family as relevant and never promotes unrelated auth debt', async () => {
    const disconnectedGoogle = service({ inspect: vi.fn(async () => undefined) })
    const tool = createConnectorListTool(disconnectedGoogle)

    await expect(tool.execute({ target: 'Hostinger email' }, {} as never)).resolves.toMatchObject({
      kind: 'connector_list',
      requested_target: 'Hostinger email',
      has_relevant_match: false,
      connectors: [{
        label: 'Google Workspace',
        status: 'not-connected',
        recommended_action: 'connect-or-reconnect',
        relevant: false,
      }],
    })

    await expect(tool.execute({ target: 'Google Workspace' }, {} as never)).resolves.toMatchObject({
      requested_target: 'Google Workspace',
      has_relevant_match: true,
      connectors: [{
        label: 'Google Workspace',
        relevant: true,
      }],
    })

    await expect(tool.execute({ target: 'Gmail' }, {} as never)).resolves.toMatchObject({
      requested_target: 'Gmail',
      has_relevant_match: true,
      connectors: [{
        label: 'Google Workspace',
        status: 'not-connected',
        services: [{ id: 'gmail', name: 'Gmail', callable: false }],
        relevant: true,
      }],
    })
  })

  it('distinguishes Outlook account authorization from a ready MCP and matches Spanish mail', async () => {
    const auth = service({ list: () => [{ key: credentialKey('mcp-client', 'outlook-mail'), label: 'Outlook Mail', methods: [{ id: 'oauth', label: 'Microsoft' }], inFlight: false }], inspect: async () => undefined })
    const tool = createConnectorListTool(auth, { list: () => [{ serverName: 'outlook-mail', transport: 'stdio', status: 'ready', toolNames: ['microsoft_mail_search'] }] })
    await expect(tool.execute({ target: 'correo Outlook' }, {} as never)).resolves.toMatchObject({ connectors: [
      { id: 'mcp-client/outlook-mail', relevant: true, recommended_action: 'connect-or-reconnect' },
      { id: 'mcp:outlook-mail', relevant: true, status: 'auth-required', recommended_action: 'connect-or-reconnect' },
    ] })
    await expect(tool.execute({ target: 'mcp' }, {} as never)).resolves.toMatchObject({ connectors: [{ relevant: false }, { relevant: false }] })
    await expect(tool.execute({ target: 'calendario Outlook' }, {} as never)).resolves.toMatchObject({ has_relevant_match: false })
  })

  it('registers the inventory with only the MCP registry', async () => {
    const tool = createConnectorListTool(undefined, { list: () => [] })
    await expect(tool.execute({}, {} as never)).resolves.toEqual({ kind: 'connector_list', connectors: [] })
  })
})
