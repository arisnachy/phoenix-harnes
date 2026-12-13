// Read-only model discovery for the isolated native qualification laboratory.
import { open, stat, realpath, readFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve, isAbsolute, relative, basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const validCount = n => Number.isSafeInteger(n) && n > 0
const limit = 32 * 1024 ** 2
const types = new Map([[0, [1, 'readUInt8']], [1, [1, 'readInt8']], [2, [2, 'readUInt16LE']],
  [3, [2, 'readInt16LE']], [4, [4, 'readUInt32LE']], [5, [4, 'readInt32LE']], [6, [4, 'readFloatLE']],
  [7, [1, 'readUInt8']], [10, [8, 'readBigUInt64LE']], [11, [8, 'readBigInt64LE']], [12, [8, 'readDoubleLE']]])
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

export async function hashArtifact(path) {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(path)) h.update(chunk)
  return h.digest('hex')
}

/** Parse bounded little-endian GGUF v2/v3 metadata, without reading tensors.
 * Large, unknown, malformed, or big-endian metadata fails closed for the lab. */
export function parseGgufMetadata(buffer) {
  let pos = 0
  const take = n => {
    if (!Number.isSafeInteger(n) || n < 0 || pos + n > buffer.length) throw new Error('Incomplete or oversized GGUF metadata')
    const part = buffer.subarray(pos, pos + n)
    pos += n
    return part
  }
  const u32 = () => take(4).readUInt32LE()
  const u64 = () => {
    const n = take(8).readBigUInt64LE()
    if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Oversized GGUF count')
    return Number(n)
  }
  const str = keep => {
    const bytes = take(u64())
    return keep ? bytes.toString('utf8') : undefined
  }
  if (take(4).toString('ascii') !== 'GGUF') throw new Error('Not a supported GGUF artifact')
  const version = u32()
  if (version !== 2 && version !== 3) throw new Error('Unsupported GGUF version or byte order')
  const tensors = u64(), count = u64()
  if (count > 100000) throw new Error('Too many GGUF metadata entries')
  const values = Object.create(null)
  const keys = new Set()
  function scalar(type, keep) {
    if (type === 8) return str(keep)
    const spec = types.get(type)
    if (!spec) throw new Error('Unsupported GGUF metadata type')
    const bytes = take(spec[0])
    if (!keep) return undefined
    const raw = bytes[spec[1]]()
    if (typeof raw === 'bigint') {
      const n = Number(raw)
      if (!Number.isSafeInteger(n)) throw new Error('Unsafe GGUF metadata integer')
      return n
    }
    return type === 7 ? raw !== 0 : raw
  }
  for (let i = 0; i < count; i++) {
    const key = str(true)
    if (key.length > 1024 || keys.has(key)) throw new Error('Invalid or repeated GGUF metadata key')
    keys.add(key)
    const type = u32()
    const keep = key === 'general.architecture' || key === 'general.file_type' ||
      key === 'tokenizer.chat_template' || key.startsWith('split.') ||
      /\.(block_count|context_length|embedding_length|full_attention_interval|attention\.(head_count|head_count_kv|key_length|value_length|sliding_window|kv_lora_rank|q_lora_rank))$/u.test(key)
    if (type !== 9) {
      const value = scalar(type, keep)
      if (keep) values[key] = value
      continue
    }
    const itemType = u32(), size = u64()
    if (size > 2000000 || itemType === 9) throw new Error('Unsupported GGUF metadata array')
    if (!keep && types.has(itemType)) { take(size * types.get(itemType)[0]); continue }
    if (keep && size > 2048) throw new Error('Oversized geometry metadata array')
    const entries = []
    for (let j = 0; j < size; j++) {
      const value = scalar(itemType, keep)
      if (keep) entries.push(value)
    }
    if (keep) values[key] = entries
  }
  return { version, tensors, values, metadataBytes: pos }
}

export async function inspectGguf(path) {
  const f = await open(path, 'r')
  try {
    const info = await f.stat()
    if (!info.isFile() || info.size < 24) throw new Error('Invalid GGUF file')
    const buffer = Buffer.alloc(Math.min(info.size, limit))
    let read = 0
    while (read < buffer.length) {
      const part = await f.read(buffer, read, buffer.length - read, read)
      if (part.bytesRead === 0) break
      read += part.bytesRead
    }
    return { ...parseGgufMetadata(buffer.subarray(0, read)), sizeBytes: info.size }
  } finally { await f.close() }
}

/** A classical KV payload estimate, not a total memory admission or a promise.
 * Unknown, MLA or sliding-window geometry deliberately yields no estimate. */
export function estimateKv(metadata, tokens, format = 'f16') {
  const v = metadata.values, arch = v['general.architecture']
  if (!validCount(tokens) || typeof arch !== 'string' || !['f16', 'q8_0', 'q4_0'].includes(format)) return undefined
  const field = key => v[arch + '.' + key]
  const layers = field('block_count'), heads = field('attention.head_count'), kv = field('attention.head_count_kv') ?? heads
  const embedding = field('embedding_length')
  if (!validCount(layers) || !validCount(heads) || !validCount(kv) || kv > heads ||
    field('attention.sliding_window') !== undefined || field('attention.kv_lora_rank') !== undefined) return undefined
  const inferred = validCount(embedding) && embedding % heads === 0 ? embedding / heads : undefined
  const dk = field('attention.key_length') ?? inferred, dv = field('attention.value_length') ?? inferred
  if (!validCount(dk) || !validCount(dv)) return undefined
  // Restrict estimates to understood layouts; do not classify unknown models
  // as dense just because the common metadata keys exist.
  const hybrid = arch === 'qwen35' || arch === 'qwen35moe'
  const dense = ['llama', 'qwen2', 'qwen3', 'qwen2moe', 'qwen3moe'].includes(arch)
  const interval = field('full_attention_interval')
  if (!dense && !hybrid || hybrid && (!validCount(interval) || interval > layers || layers % interval !== 0)) return undefined
  if (format !== 'f16' && (dk % 32 !== 0 || dv % 32 !== 0)) return undefined
  const attentionLayers = hybrid ? layers / interval : layers
  const bytesPerElement = { f16: 2, q8_0: 34 / 32, q4_0: 18 / 32 }[format]
  const attentionBytes = tokens * attentionLayers * kv * (dk + dv) * bytesPerElement
  return Number.isSafeInteger(attentionBytes) ? { attentionBytes, attentionLayers,
    kind: hybrid ? 'hybrid-attention-only' : 'classical-attention-only', format,
    excludes: ['weights', 'compute-buffers', 'alignment', 'recurrent-state', 'runtime-overhead'] } : undefined
}

function contained(root, target) {
  const r = relative(root, target)
  return r !== '' && r !== '..' && !r.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) && !isAbsolute(r)
}

function ollamaParts(identifier) {
  const name = identifier.replace(/^ollama:(?:\/\/)?/u, '')
  const m = /^(?:([a-zA-Z0-9][a-zA-Z0-9._-]*)\/)?([a-zA-Z0-9][a-zA-Z0-9._-]*)(?::([a-zA-Z0-9][a-zA-Z0-9._-]*))?$/u.exec(name)
  if (!m || name.length > 160 || m.slice(1).some(x => x === '.' || x === '..')) {
    throw new Error('Unsupported Ollama identifier; specify a local GGUF path or library/namespace model:tag')
  }
  return [m[1] ?? 'library', m[2], m[3] ?? 'latest']
}

// A custom template or unsupported generation setting stays on Ollama.
async function readSamplingDefaults(base, layers) {
  const seen = new Set()
  let defaults = {}
  for (const layer of layers) {
    if (!/(?:\.template|\.params)$/u.test(layer.mediaType)) continue
    if (seen.has(layer.mediaType) || !/^sha256:[a-f0-9]{64}$/u.test(layer.digest)
      || !validCount(layer.size) || layer.size > 65536) return
    seen.add(layer.mediaType)
    const path = await realpath(join(base, 'blobs', layer.digest.replace(':', '-')))
    const info = await stat(path)
    if (!contained(base, path) || !info.isFile() || info.size !== layer.size) return
    const bytes = await readFile(path)
    if (hash(bytes) !== layer.digest.slice(7)) return
    if (layer.mediaType.endsWith('.template')) {
      if (!/^\{\{\s*\.Prompt\s*\}\}$/u.test(bytes.toString().trim())) return
      continue
    }
    defaults = JSON.parse(bytes.toString())
    if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) return
    for (const [key, value] of Object.entries(defaults)) {
      if (!Number.isFinite(value)) return
      if (key === 'top_k' && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647) continue
      if (key === 'top_p' && value >= 0 && value <= 1) continue
      if (key === 'temperature' && value >= 0 && value <= 2) continue
      if (key === 'presence_penalty' && Math.abs(value) <= 2) continue
      return
    }
  }
  return defaults
}

async function resolveOllama(identifier, env, home, textOnly) {
  const parts = ollamaParts(identifier)
  // The explicitly configured model store takes precedence; never silently
  // fall back to a different store when an override is present.
  const roots = env.OLLAMA_MODELS?.trim() ? [env.OLLAMA_MODELS] :
    [join(home, '.ollama', 'models'), ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Ollama', 'models')] : [])]
  for (const root of roots) {
    let base, manifest
    try {
      base = await realpath(resolve(root))
      manifest = await realpath(join(base, 'manifests', 'registry.ollama.ai', ...parts))
    } catch (error) { if (error?.code === 'ENOENT') continue; throw error }
    const info = await stat(manifest)
    if (!contained(base, manifest) || !info.isFile() || info.size > 1024 ** 2) throw new Error('Unsafe Ollama manifest')
    const bytes = await readFile(manifest)
    const record = JSON.parse(bytes.toString('utf8'))
    if (!Array.isArray(record.layers) || record.layers.length > 128) throw new Error('Invalid Ollama layers')
    const models = record.layers.filter(layer => layer?.mediaType === 'application/vnd.ollama.image.model')
    const supported = new Set(['model', 'template', 'params', 'license'].map(x => 'application/vnd.ollama.image.' + x))
    if (textOnly) {
      const projector = 'application/vnd.ollama.image.projector'
      if (record.layers.filter(l => l?.mediaType === projector).length === 1) supported.add(projector)
      // Some Ollama stores append a reference to the original registry manifest.
      // Accept it only when it authenticates the same ordered layers.
      const type = 'application/vnd.docker.distribution.manifest.v2+json'
      const ref = record.layers.at(-1)
      if (ref?.mediaType === type) {
        if (!/^sha256:[a-f0-9]{64}$/u.test(ref.digest) || !validCount(ref.size) || ref.size > 1024 ** 2) {
          throw new Error('Invalid registry manifest identity')
        }
        const file = await realpath(join(base, 'blobs', ref.digest.replace(':', '-')))
        const meta = await stat(file)
        if (!contained(base, file) || !meta.isFile() || meta.size !== ref.size) throw new Error('Unsafe registry manifest')
        const original = await readFile(file)
        if (hash(original) !== ref.digest.slice(7)) throw new Error('Registry manifest identity mismatch')
        const layers = JSON.parse(original.toString('utf8')).layers
        record.layers.pop()
        const index = record.layers.at(-1)
        if (index?.mediaType === 'application/vnd.ollama.manifest.list.v2+json') {
          if (!/^sha256:[a-f0-9]{64}$/u.test(index.digest) || !validCount(index.size) || index.size > 1024 ** 2) {
            throw new Error('Invalid manifest index')
          }
          const location = await realpath(join(base, 'blobs', index.digest.replace(':', '-')))
          const info = await stat(location)
          if (!contained(base, location) || !info.isFile() || info.size !== index.size) throw new Error('Unsafe manifest index')
          const data = await readFile(location)
          if (hash(data) !== index.digest.slice(7)) throw new Error('Invalid manifest index hash')
          const list = JSON.parse(data.toString('utf8'))
          const entries = Array.isArray(list?.manifests) ? list.manifests.filter(item => item?.digest === ref.digest) : []
          if (list?.schemaVersion !== 2 || list.mediaType !== index.mediaType || entries.length !== 1
            || entries[0].mediaType !== type || entries[0].runner !== 'llamacpp' || entries[0].format !== 'gguf') {
            throw new Error('Incompatible manifest index')
          }
          record.layers.pop()
        }
        if (!Array.isArray(layers) || layers.length !== record.layers.length || layers.some((l, i) =>
          ['mediaType', 'digest', 'size'].some(key => l?.[key] !== record.layers[i]?.[key]))) {
          throw new Error('Registry manifest layers mismatch')
        }
      }
    }
    if (models.length !== 1 || record.layers.some(layer => !supported.has(layer?.mediaType))) {
      throw new Error('Ollama model contains unsupported auxiliary components; use the original backend')
    }
    const layer = models[0]
    if (!/^sha256:[a-f0-9]{64}$/u.test(layer.digest) || !validCount(layer.size)) throw new Error('Invalid model digest or size')
    const path = await realpath(join(base, 'blobs', layer.digest.replace(':', '-')))
    const blob = await stat(path)
    if (!contained(base, path) || !blob.isFile() || blob.size !== layer.size) throw new Error('Ollama blob identity mismatch')
    // Ollama template/parameters are not automatically equivalent to the
    // embedded Jinja template. Report this limitation for the native lab.
    const vision = record.layers.find(item => item.mediaType === 'application/vnd.ollama.image.projector')
    let projector
    if (vision && /^sha256:[a-f0-9]{64}$/u.test(vision.digest) && validCount(vision.size)) {
      const file = await realpath(join(base, 'blobs', vision.digest.replace(':', '-'))).catch(() => undefined)
      if (file && contained(base, file) && file !== path) {
        const info = await stat(file)
        if (info.isFile() && info.size === vision.size) projector = { path: file, sha256: vision.digest.slice(7) }
      }
    }
    return { path, projector, source: 'ollama', expectedDigest: layer.digest.slice(7), manifestSha256: hash(bytes),
      samplingDefaults: textOnly ? await readSamplingDefaults(base, record.layers).catch(() => undefined) : undefined,
      templateOrParameterOverlay: record.layers.some(l => /(?:\.template|\.params)$/u.test(l.mediaType)) }
  }
  throw new Error('Installed Ollama manifest not found in supported local stores')
}

/** Resolve existing local weights, including standard split GGUF names.
 * No network requests, downloads, file copies or mutations. */
export async function resolveLocalArtifact(identifier, env = process.env, home = homedir(), { textOnly = false } = {}) {
  const selected = /^ollama:/u.test(identifier) ? await resolveOllama(identifier, env, home, textOnly) :
    { path: await realpath(resolve(identifier.startsWith('file:') ? fileURLToPath(identifier) : identifier)), source: 'file' }
  const first = await inspectGguf(selected.path)
  const split = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/iu.exec(basename(selected.path))
  const shardCount = first.values['split.count'] ?? 1
  let paths = [selected.path]
  if (shardCount > 1 || split) {
    if (selected.source !== 'file' || !split || Number(split[2]) !== 1 || Number(split[3]) !== shardCount ||
      !validCount(shardCount) || shardCount > 128 || first.values['split.no'] !== 0) {
      throw new Error('Unsupported or incomplete GGUF shard set; select the first standard shard')
    }
    paths = []
    let tensors = 0
    for (let i = 1; i <= shardCount; i++) {
      const file = await realpath(join(dirname(selected.path), split[1] + '-' + String(i).padStart(5, '0') + '-of-' + split[3] + '.gguf'))
      if (dirname(file) !== dirname(selected.path)) throw new Error('Shard escaped the selected model directory')
      const header = i === 1 ? first : await inspectGguf(file)
      if (header.values['split.no'] !== i - 1 || header.values['split.count'] !== shardCount ||
        header.values['split.tensors.count'] !== first.values['split.tensors.count']) throw new Error('GGUF shard metadata mismatch')
      paths.push(file); tensors += header.tensors
    }
    if (new Set(paths).size !== shardCount || tensors !== first.values['split.tensors.count']) throw new Error('Incomplete GGUF tensor set')
  }
  if (typeof first.values['general.architecture'] !== 'string') throw new Error('Missing GGUF architecture')
  return { ...selected, paths, metadata: first }
}

export async function artifactIdentity(resolved) {
  const artifacts = []
  for (const path of resolved.paths) {
    const before = await stat(path), sha256 = await hashArtifact(path), after = await stat(path)
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('Model changed during hashing')
    artifacts.push({ sizeBytes: before.size, sha256 })
  }
  if (resolved.expectedDigest && artifacts[0].sha256 !== resolved.expectedDigest) throw new Error('Ollama model digest failed verification')
  return artifacts
}
