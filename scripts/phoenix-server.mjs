#!/usr/bin/env node
/** Server mode reuses the canonical Web Host. No network mutation or public bind. */
import { execFile, spawn } from 'node:child_process'
import { cpus, freemem, hostname, networkInterfaces, platform, totalmem, uptime } from 'node:os'
import { isIP } from 'node:net'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
const ROOT = fileURLToPath(new URL('../', import.meta.url))
export function portNumber(value = '8080') {
  if (!/^\d{1,5}$/u.test(String(value))) throw Error('Invalid port')
  const n = Number(value)
  if (n < 1024 || n > 65535) throw Error('Port must be 1024–65535')
  return n
}
const ipv4 = value => {
  if (typeof value !== 'string' || isIP(value) !== 4) throw Error('Invalid IPv4 address')
  return value.split('.').reduce((n, part) => n * 256 + Number(part), 0)
}
export function networkPlan({ address, prefix, gateway, dns = [] }) {
  const a = ipv4(address), g = ipv4(gateway)
  if (!Number.isInteger(prefix) || prefix < 1 || prefix > 30) throw Error('Prefix must be 1–30')
  const size = 2 ** (32 - prefix), first = Math.floor(a / size) * size, last = first + size - 1
  if (a <= first || a >= last || g <= first || g >= last || g === a) throw Error('Gateway and address must be distinct usable addresses on the same subnet')
  if (!Array.isArray(dns) || dns.length > 4 || dns.some(x => typeof x !== 'string' || !isIP(x))) throw Error('Invalid DNS list')
  return { status: 'proposal', address, prefix, gateway, dns, applied: false,
    required: ['Check DHCP pool and reservation', 'Verify address availability on authorized LAN', 'Capture current routes, DNS and interface configuration', 'Keep independent recovery access and timed rollback', 'Obtain explicit approval before changes'],
    limitations: ['Validation is arithmetic only; address availability and reachability are not established. No operating-system settings are changed.'] }
}
function command(file, args) {
  return new Promise(resolve => execFile(file, args, { encoding: 'utf8', windowsHide: true, shell: false, timeout: 3500, maxBuffer: 128 * 1024 }, (error, stdout) => resolve(error ? null : stdout.trim())))
}
function parse(value) { try { return JSON.parse(value) } catch { return null } }
export async function doctor(run = command, os = platform()) {
  const interfaces = Object.entries(networkInterfaces()).flatMap(([name, rows]) => (rows ?? []).filter(x => !x.internal).map(x => ({ name, address: x.address, family: x.family, cidr: x.cidr })))
  const windowsProbe = "$ErrorActionPreference='Stop'; @(Get-NetIPConfiguration | ForEach-Object { [pscustomobject]@{ interface=$_.InterfaceAlias; gateway=@($_.IPv4DefaultGateway.NextHop); dns=@($_.DNSServer.ServerAddresses) } }) | ConvertTo-Json -Compress -Depth 4"
  const [routes, overlay, gpu] = await Promise.all([
    os === 'win32' ? run('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(windowsProbe,'utf16le').toString('base64')]).then(parse)
      : os === 'linux' ? run('ip',['-j','route','show','default']).then(parse) : Promise.resolve(null),
    run('tailscale',['ip','-4']),
    run('nvidia-smi',['--query-gpu=name,memory.total,memory.used,temperature.gpu','--format=csv,noheader,nounits']),
  ])
  return { schema: 1, status: 'observed', observedAt: new Date().toISOString(), host: hostname(), platform: os, uptimeSeconds: uptime(),
    cpuThreads: cpus().length, memory: { totalBytes: totalmem(), freeBytes: freemem() },
    interfaces, routes, overlayIPv4: typeof overlay === 'string' && isIP(overlay) === 4 ? overlay : null,
    gpu: gpu === null ? null : gpu.split(/\r?\n/u).filter(Boolean).slice(0,16),
    exposure: 'loopback-only server launch', limitations: ['Missing probes are unavailable, not evidence of failure.', 'Routes are an OS snapshot; reachability and firewall rules are not verified.', 'Diagnostics contain local network identifiers; share only with authorized operators.'] }
}
export function launchSpec(port = 8080, root = ROOT, node = process.execPath) {
  return { file: node, args: [join(root,'scripts','phoenix-web-entry.mjs'),'--no-open','--host','127.0.0.1','--port',String(portNumber(port))], cwd: root }
}
function unitQuote(value) {
  if (typeof value !== 'string' || !value || /[\x00-\x1f\x7f]/u.test(value)) throw Error('Invalid service path')
  return '"' + value.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('%','%%').replaceAll('$','$$') + '"'
}
export function systemdUnit({ port = 8080, root = ROOT, node = process.execPath } = {}) {
  if (!root.startsWith('/') || !node.startsWith('/')) throw Error('Absolute Linux paths required')
  const spec = launchSpec(port,root,node)
  return ['[Unit]','Description=PHOENIX private AI server','After=network-online.target','StartLimitIntervalSec=300','StartLimitBurst=5','','[Service]','Type=simple',
    'WorkingDirectory='+unitQuote(root),'ExecStart='+[spec.file,...spec.args].map(unitQuote).join(' '),
    'Restart=on-failure','RestartSec=10','TimeoutStopSec=45','UMask=0077','NoNewPrivileges=true',
    'Environment=PHOENIX_COMPANION_BOOTSTRAP=0','Environment=PHOENIX_ANATOMY_AUTO_INSTALL=0','','[Install]','WantedBy=default.target',''].join('\n')
}
async function main(args) {
  const [action='doctor', ...rest] = args
  if (action === 'doctor' && rest.length === 0) return console.log(JSON.stringify(await doctor(),null,2))
  if (action === 'plan-ip' && rest.length >= 3 && rest.length <= 7) {
    const [address,prefix,gateway,...dns] = rest
    if (!/^\d{1,2}$/u.test(prefix)) throw Error('Invalid prefix')
    return console.log(JSON.stringify(networkPlan({address,prefix:Number(prefix),gateway,dns}),null,2))
  }
  if (action === 'systemd-unit' && rest.length <= 1) return process.stdout.write(systemdUnit({port:portNumber(rest[0])}))
  if (action === 'run' && rest.length <= 1) {
    const spec = launchSpec(portNumber(rest[0]))
    const child = spawn(spec.file,spec.args,{cwd:spec.cwd,stdio:'inherit',shell:false,windowsHide:true,env:{...process.env,PHOENIX_COMPANION_BOOTSTRAP:'0',PHOENIX_ANATOMY_AUTO_INSTALL:'0'}})
    child.once('error',error=>{console.error(error.message);process.exitCode=1})
    child.once('exit',(code,signal)=>{process.exitCode=code ?? (signal ? 1 : 0)})
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{if(child.exitCode===null)child.kill(signal)})
    return
  }
  throw Error('Usage: phoenix-server.mjs doctor | plan-ip ADDRESS PREFIX GATEWAY [DNS...] | systemd-unit [PORT] | run [PORT]')
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1})
}
