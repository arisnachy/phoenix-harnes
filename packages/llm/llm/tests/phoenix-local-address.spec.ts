import { describe, expect, it } from 'vitest'
import { phoenixLocalProxyAddress } from '../src/phoenix-local-address.ts'
describe('Phoenix Local same-instance transport', () => {
  it('keeps default clients compatible and pins custom listeners and clients to one loopback address', () => {
    expect(phoenixLocalProxyAddress()).toEqual({ port: 17842, baseURL: 'http://127.0.0.1:17842/v1' })
    expect(phoenixLocalProxyAddress('17843')).toEqual({ port: 17843, baseURL: 'http://127.0.0.1:17843/v1' })
  })
  it.each(['0', '1', '65536', '1e4', '17843/path', '127.0.0.1:17843'])('fails closed for invalid port %s', (port) => {
    expect(() => phoenixLocalProxyAddress(port)).toThrow(/PHOENIX_LOCAL_PROXY_PORT/)
  })
})
