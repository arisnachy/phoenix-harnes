/** Resolve one explicit loopback port for both the host and its built-in local client. */
export function phoenixLocalProxyAddress(value?: string): { port: number; baseURL: string } {
  const port = value === undefined ? 17_842 : Number(value)
  if (value !== undefined && (!/^\d{4,5}$/u.test(value) || port < 1024 || port > 65535)) {
    throw new Error('PHOENIX_LOCAL_PROXY_PORT must be an integer from 1024 to 65535')
  }
  return { port, baseURL: `http://127.0.0.1:${port}/v1` }
}
