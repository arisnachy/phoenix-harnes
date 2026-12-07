import type {
  AuthorizationEntry,
  AuthorizationService,
  AuthorizationTelemetry,
} from '@phoenix-ai/dsh-authorization'
import type { McpConnectorEntry, McpConnectorRegistry } from '@phoenix-ai/dsh-mcp-connector-registry'
import {
  defineTool,
  type JsonValue,
  type ToolDefinition,
} from '@phoenix-ai/dsh-tools'

type ConnectorListService = Pick<AuthorizationService, 'list' | 'inspect'>
type McpConnectorListService = Pick<McpConnectorRegistry, 'list'>
type AuthorizationStatus = 'connected' | 'not-connected' | 'unknown'
type ConnectorStatus = AuthorizationStatus | McpConnectorEntry['status']
type ConnectorRecommendedAction = 'use' | 'connect-or-reconnect' | 'wait' | 'repair' | 'inspect'
type AuthorizationConnector = {
  id: string
  label: string
  methods: { id: string; label: string }[]
  status: AuthorizationStatus
  recommended_action: ConnectorRecommendedAction
  in_flight: boolean
  disconnectable?: true
  services: JsonValue[]
}
type McpConnector = {
  kind: 'mcp'
  id: string
  label: string
  methods: []
  status: McpConnectorEntry['status']
  recommended_action: ConnectorRecommendedAction
  in_flight: false
  services: []
  transport: McpConnectorEntry['transport']
  tools: string[]
  reason_code?: NonNullable<McpConnectorEntry['reasonCode']>
}

type ConnectorListResult = {
  kind: 'connector_list'
  requested_target?: string
  has_relevant_match?: boolean
  connectors: {
    id: string
    label: string
    methods: { id: string; label: string }[]
    status: ConnectorStatus
    recommended_action: ConnectorRecommendedAction
    in_flight: boolean
    disconnectable?: true
    services: JsonValue[]
    kind?: 'mcp'
    transport?: McpConnectorEntry['transport']
    tools?: string[]
    reason_code?: NonNullable<McpConnectorEntry['reasonCode']>
    relevant?: boolean
  }[]
}

function connectorStatus(telemetry: AuthorizationTelemetry | undefined, inspectable: boolean): AuthorizationStatus {
  if (telemetry !== undefined) return 'connected'
  return inspectable ? 'not-connected' : 'unknown'
}

function authorizationRecommendedAction(status: AuthorizationStatus): ConnectorRecommendedAction {
  if (status === 'connected') return 'use'
  if (status === 'not-connected') return 'connect-or-reconnect'
  return 'inspect'
}

function mcpRecommendedAction(status: McpConnectorEntry['status']): ConnectorRecommendedAction {
  if (status === 'ready') return 'use'
  if (status === 'auth-required') return 'connect-or-reconnect'
  if (status === 'starting') return 'wait'
  return 'repair'
}

const GENERIC_TARGET_TOKENS = new Set([
  'connector', 'connectors', 'conector', 'conectores', 'service', 'services', 'servicio', 'servicios', 'tool', 'tools', 'mcp',
])

const CAPABILITY_ALIASES: Readonly<Record<string, string>> = {
  correo: 'mail', correos: 'mail', email: 'mail', emails: 'mail', hotmail: 'outlook',
  calendario: 'calendar', calendarios: 'calendar', agenda: 'calendar',
  archivo: 'file', archivos: 'file', files: 'file', fichero: 'file', ficheros: 'file',
  contactos: 'contacts', contacto: 'contacts', contact: 'contacts',
  documentos: 'document', documento: 'document', documents: 'document', docs: 'document',
  hojas: 'spreadsheet', spreadsheets: 'spreadsheet', sheets: 'spreadsheet',
  repositorio: 'repository', repositorios: 'repository', repo: 'repository', repositories: 'repository',
  diseno: 'design', reuniones: 'meeting', meetings: 'meeting',
}


function targetTokens(value: string): string[] {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(token => token.length >= 2)
    .map(token => Object.hasOwn(CAPABILITY_ALIASES, token) ? CAPABILITY_ALIASES[token] ?? token : token)
}

function relevantToTarget(
  connector: ConnectorListResult['connectors'][number],
  target: string,
): boolean {
  const requested = targetTokens(target)
  if (requested.length === 0) return false
  const required = requested.filter(token => !GENERIC_TARGET_TOKENS.has(token))
  if (required.length === 0) return false
  const searchable = targetTokens(JSON.stringify([connector.id, connector.label, connector.services, connector.tools ?? []]))
  const haystack = new Set(searchable)
  return required.every(token => haystack.has(token))
}

function serviceViews(
  telemetry: AuthorizationTelemetry | undefined,
  advertised: AuthorizationEntry['connectors'],
): JsonValue[] {
  const connectors = telemetry?.kind === 'account' && telemetry.connectors !== undefined
    ? telemetry.connectors
    : advertised ?? []
  return connectors.map(connector => ({
    id: connector.id,
    name: connector.name,
    ...(connector.description === undefined ? {} : { description: connector.description }),
    ...(connector.category === undefined ? {} : { category: connector.category }),
    accessible: connector.accessible,
    enabled: connector.enabled,
    ...(connector.installed === undefined ? {} : { installed: connector.installed }),
    ...(connector.callable === undefined ? {} : { callable: connector.callable }),
  }))
}

async function projectEntry(
  authorization: ConnectorListService,
  entry: AuthorizationEntry,
): Promise<AuthorizationConnector> {
  let telemetry: AuthorizationTelemetry | undefined
  let inspectable = false
  try {
    telemetry = await authorization.inspect(entry.key)
    inspectable = true
  } catch {
    // Provider telemetry is optional. A failed inspection must not hide the
    // authorization flow or turn a read-only inventory call into a failure.
  }
  const status = connectorStatus(telemetry, inspectable)
  return {
    id: entry.key,
    label: entry.label,
    methods: entry.methods.map(method => ({ id: method.id, label: method.label })),
    status,
    recommended_action: entry.inFlight ? 'wait' : authorizationRecommendedAction(status),
    in_flight: entry.inFlight,
    ...(entry.disconnectable === true ? { disconnectable: true as const } : {}),
    services: serviceViews(telemetry, entry.connectors),
  }
}

function projectMcpEntry(entry: McpConnectorEntry): McpConnector {
  return {
    kind: 'mcp',
    id: `mcp:${entry.serverName}`,
    label: `MCP ${entry.serverName}`,
    methods: [],
    status: entry.status,
    recommended_action: mcpRecommendedAction(entry.status),
    in_flight: false,
    services: [],
    transport: entry.transport,
    tools: [...entry.toolNames],
    ...(entry.reasonCode === undefined ? {} : { reason_code: entry.reasonCode }),
  }
}

/**
 * Create the model-facing, read-only connector inventory tool.
 * @param authorization - optional authorization service owning provider flows and safe telemetry.
 * @param mcpConnectors - optional registry owning secret-free MCP lifecycle state.
 * @returns Tool definition that reports connector state without credential values.
 */
export function createConnectorListTool(
  authorization?: ConnectorListService,
  mcpConnectors?: McpConnectorListService,
): ToolDefinition {
  return defineTool({
    name: 'connector_list',
    description: 'For a user request to show/report MCP connector statuses, call connector_list first (target=mcp), before any phoenix_visualize call. This tool provides a truthful inline status table from the live MCP runtime; do NOT invent, duplicate or draw an unpopulated status table. List installed/authorized connectors and callable services without changing access. When the user names a service or capability, pass that concise name in target so PHOENIX can mark only task-relevant connectors. Results returned without target are inventory-only and must never trigger a user-facing Connect/Reconnect action; re-call with target first. Call this only when the needed connector is not already directly available, selection is ambiguous, or a connector just failed. Follow recommended_action: use, connect-or-reconnect, wait, repair, or inspect. Never surface an unrelated connector merely because it needs authorization. If target has no relevant match, call connector_discover for that target.',
    parameters: {
      target: { type: 'string' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', const: 'connector_list', required: true },
          requested_target: { type: 'string' },
          has_relevant_match: { type: 'boolean' },
          connectors: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: { type: 'string', const: 'mcp' },
                id: { type: 'string', required: true },
                label: { type: 'string', required: true },
                methods: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      id: { type: 'string', required: true },
                      label: { type: 'string', required: true },
                    },
                  },
                },
                status: {
                  type: 'string',
                  enum: ['connected', 'not-connected', 'unknown', 'starting', 'ready', 'disconnected', 'failed', 'auth-required'],
                  required: true,
                },
                recommended_action: {
                  type: 'string',
                  enum: ['use', 'connect-or-reconnect', 'wait', 'repair', 'inspect'],
                  required: true,
                },
                in_flight: { type: 'boolean', required: true },
                disconnectable: { type: 'boolean' },
                services: { type: 'array', items: { type: 'json' }, required: true },
                transport: { type: 'string', enum: ['stdio', 'streamable-http'] },
                tools: { type: 'array', items: { type: 'string' } },
                reason_code: {
                  type: 'string',
                  enum: ['connection-failed', 'connection-lost', 'authorization-required', 'retry-exhausted', 'endpoint-not-found'],
                },
                relevant: { type: 'boolean' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (args, value) => {
        const target = args.target?.trim().toLowerCase()
        if (target !== 'mcp') return {}
        const mcp = value.connectors.filter(connector => connector.kind === 'mcp')
        return {
          artifact: {
            id: 'phoenix-live-mcp-inventory',
            mime: 'application/vnd.phoenix.visual+json',
            title: 'Estado real de conectores MCP',
            executable: false,
            data: mcpConnectors === undefined ? {
              visualType: 'metrics',
              metrics: [{ label: 'Registro MCP del Host', value: 'No disponible' }],
            } : mcp.length === 0 ? {
              visualType: 'metrics',
              metrics: [{ label: 'MCP observados en esta sesión', value: 0 }],
            } : {
              visualType: 'table',
              columns: ['Conector', 'Estado', 'Herramientas', 'Diagnóstico'],
              rows: mcp.map(connector => [
                connector.label, connector.status, connector.tools?.length ?? 0,
                connector.reason_code ?? 'Sin error reportado',
              ]),
            },
          },
        }
      },
    },
    async execute(args) {
      const authorizationEntries = authorization === undefined
        ? []
        : await Promise.all(authorization.list().map(entry => projectEntry(authorization, entry)))
      const mcpEntries = mcpConnectors?.list().map(entry => {
        const projected = projectMcpEntry(entry)
        const flow = authorizationEntries.find(candidate => candidate.id === `mcp-client/${entry.serverName.toLowerCase().replaceAll('_', '-')}`)
        if (flow === undefined) return projected
        // A running server advertises tools even before a scoped account is authorized.
        if (flow.in_flight) return { ...projected, recommended_action: 'wait' as const }
        if (entry.status === 'ready' && flow.status === 'not-connected') {
          return { ...projected, status: 'auth-required' as const, recommended_action: 'connect-or-reconnect' as const, reason_code: 'authorization-required' as const }
        }
        if (entry.status === 'ready' && flow.status === 'unknown') {
          return { ...projected, recommended_action: 'inspect' as const }
        }
        return projected
      }) ?? []
      const entries = [...authorizationEntries, ...mcpEntries]
      const target = args.target?.trim()
      if (target === undefined || target.length === 0) {
        return { kind: 'connector_list', connectors: entries } satisfies ConnectorListResult
      }
      const connectors = entries.map(connector => ({
        ...connector,
        relevant: relevantToTarget(connector, target),
      }))
      return {
        kind: 'connector_list',
        requested_target: target,
        has_relevant_match: connectors.some(connector => connector.relevant),
        connectors,
      } satisfies ConnectorListResult
    },
    presentCall(args) {
      const target = args.target?.trim()
      return {
        card: 'generic',
        title: target === undefined || target.length === 0 ? 'Connector inventory' : `Connector: ${target}`,
        kind: 'execute',
        rawInput: target ?? 'connector_list',
      }
    },
  })
}
