/** Read-only preview of GDA viewport captures; no desktop or browser capture. */
import { createHash, randomBytes } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { GameWebRouteHost } from './godot-web-bundle.ts'

export const PHOENIX_GODOT_LIVE_MIME = 'application/vnd.phoenix.game+godot-live'
const ROUTE = '/phoenix-games/live'
const TOKEN = /^[a-f0-9]{48}$/u
const MAX_PNG = 8 * 1024 * 1024
const sources = new Map<string, string>()
let mounted = false

export interface GodotLiveState {
  readonly engine: 'godot'
  readonly status: 'running' | 'paused' | 'stopped' | 'stale'
  readonly capturedAt: number
  readonly width: number
  readonly height: number
  readonly bytes: number
  readonly sha256: string
  readonly sessionId: string
  readonly renderFrame: number
  readonly scene: string
}

function boundedFile(folder: string, name: string, size: number): Buffer {
  const path = join(folder, name)
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || realpathSync(path) !== path || stat.size > size) {
    throw new Error('Invalid runtime evidence file')
  }
  return readFileSync(path)
}

function snapshot(folder: string): { state: GodotLiveState; png: Buffer } {
  if (realpathSync(folder) !== folder || lstatSync(folder).isSymbolicLink()) throw new Error('Runtime directory changed')
  const raw = JSON.parse(boundedFile(folder, 'state.json', 16 * 1024).toString('utf8')) as Record<string, unknown>
  const png = boundedFile(folder, 'latest.png', MAX_PNG)
  const hash = createHash('sha256').update(png).digest('hex')
  const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  if (raw.schemaVersion !== 1 || raw.engine !== 'godot' || !integer(raw.capturedAt)
    || !integer(raw.width) || !integer(raw.height) || raw.width < 1 || raw.height < 1
    || raw.width > 4096 || raw.height > 4096 || !integer(raw.renderFrame)
    || typeof raw.sessionId !== 'string' || raw.sessionId.length > 128 || typeof raw.scene !== 'string'
    || raw.scene.length > 512 || raw.sha256 !== hash || raw.bytes !== png.length || png.length < 33
    || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || png.readUInt32BE(16) !== raw.width || png.readUInt32BE(20) !== raw.height
    || (raw.status !== 'running' && raw.status !== 'paused' && raw.status !== 'stopped')) {
    throw new Error('Native viewport capture does not match its receipt')
  }
  const status = raw.status === 'running' && Date.now() - raw.capturedAt > 12_000 ? 'stale' : raw.status
  return { png, state: { engine: 'godot', status, capturedAt: raw.capturedAt, width: raw.width,
    height: raw.height, bytes: png.length, sha256: hash, sessionId: raw.sessionId,
    renderFrame: raw.renderFrame, scene: raw.scene } }
}

/** Publish a capability-bearing, read-only URL for a task-owned capture folder. */
export function publishGodotLive(path: string, workspace: string): { url: string; state: GodotLiveState } {
  if (!mounted) throw new Error('Godot Live route is not mounted')
  if (!workspace?.trim() || !path?.trim()) throw new Error('Game workspace and runtime evidence folder required')
  const root = realpathSync(workspace)
  const folder = realpathSync(resolve(root,path))
  const child = relative(root,folder)
  if (!child || child === '..' || child.startsWith('..'+sep) || isAbsolute(child)
    || !child.endsWith('.phoenix-game-runtime')) throw new Error('Capture folder must remain inside the task workspace')
  const { state } = snapshot(folder)
  let token = [...sources].find(([,value]) => value === folder)?.[0]
  if (token === undefined) {
    if (sources.size >= 32) throw new Error('Too many active game preview sessions; restart the preview host')
    token = randomBytes(24).toString('hex')
    sources.set(token, folder)
  }
  return { url: ROUTE+'/'+token+'/status.json',state }
}

/** The host registers these two read-only resources exactly once. */
export function mountGodotLiveRoute(server: GameWebRouteHost): () => void {
  if (mounted) return () => {}
  const dispose=server.register({ kind:'prefix',path:ROUTE,handler:serveGodotLiveFile })
  mounted=true
  return ()=>{mounted=false;sources.clear();dispose()}
}

export function serveGodotLiveFile(req: IncomingMessage, res: ServerResponse): void {
  const match = /^\/phoenix-games\/live\/([a-f0-9]{48})\/(status\.json|frame\.png)$/u.exec(new URL(req.url??'/', 'http://localhost').pathname)
  if (!match || !match[1] || !TOKEN.test(match[1]) || !sources.has(match[1])) {res.writeHead(404).end();return}
  if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405).end();return}
  try {
    const folder=sources.get(match[1])
    if(!folder){res.writeHead(404).end();return}
    const { state,png }=snapshot(folder)
    const body=match[2]==='frame.png'?png:Buffer.from(JSON.stringify(state))
    res.setHeader('Content-Type',match[2]==='frame.png'?'image/png':'application/json; charset=utf-8')
    res.setHeader('Content-Length',body.length)
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.writeHead(200).end(req.method==='HEAD'?undefined:body)
  }catch {res.writeHead(409).end()}
}
