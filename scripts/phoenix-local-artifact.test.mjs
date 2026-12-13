import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { parseGgufMetadata, estimateKv, resolveLocalArtifact, artifactIdentity } from './phoenix-local-artifact.mjs'

function u32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
function u64(n) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }
function str(s) { const b = Buffer.from(s); return Buffer.concat([u64(b.length), b]) }
function gguf(values, tensors = 1) {
  return Buffer.concat([Buffer.from('GGUF'), u32(3), u64(tensors), u64(Object.keys(values).length),
    ...Object.entries(values).flatMap(([key, value]) => [
      str(key), u32(typeof value === 'string' ? 8 : 4), typeof value === 'string' ? str(value) : u32(value),
    ])])
}
function geometry(arch, layers = 32) {
  return { 'general.architecture': arch, [arch + '.block_count']: layers,
    [arch + '.attention.head_count']: 32, [arch + '.attention.head_count_kv']: 8,
    [arch + '.attention.key_length']: 128, [arch + '.attention.value_length']: 128,
    [arch + '.context_length']: 262144 }
}

test('metadata reads native capacity and estimates only known attention layouts', () => {
  const dense = parseGgufMetadata(gguf(geometry('llama')))
  assert.equal(dense.values['llama.context_length'], 262144)
  assert.equal(estimateKv(dense, 77000).attentionBytes, 77000 * 32 * 8 * 256 * 2)
  assert.equal(estimateKv(dense, 77000, 'q8_0').attentionBytes, 77000 * 32 * 8 * 256 * 34 / 32)
  const hybrid = parseGgufMetadata(gguf({ ...geometry('qwen35'), 'qwen35.full_attention_interval': 4 }))
  assert.equal(estimateKv(hybrid, 77000).attentionLayers, 8)
  assert.equal(estimateKv(hybrid, 77000).kind, 'hybrid-attention-only')
  assert.equal(estimateKv(parseGgufMetadata(gguf(geometry('deepseek2'))), 77000), undefined)
  assert.equal(estimateKv(parseGgufMetadata(gguf({ ...geometry('llama'), 'llama.attention.sliding_window': 4096 })), 77000), undefined)
  assert.throws(() => parseGgufMetadata(Buffer.from('bad!')))
  assert.throws(() => parseGgufMetadata(gguf(geometry('llama')).subarray(0, 33)))
})

test('Ollama resolves the existing verified blob without copying and rejects auxiliary layers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phx-artifact-'))
  try {
    const blob = gguf(geometry('qwen3'))
    const digest = createHash('sha256').update(blob).digest('hex')
    const store = join(root, 'models')
    const manifests = join(store, 'manifests', 'registry.ollama.ai', 'library', 'demo')
    await mkdir(manifests, { recursive: true })
    await mkdir(join(store, 'blobs'))
    const path = join(store, 'blobs', 'sha256-' + digest)
    await writeFile(path, blob)
    const layer = { mediaType: 'application/vnd.ollama.image.model', digest: 'sha256:' + digest, size: blob.length }
    const manifest = join(manifests, 'latest')
    await writeFile(manifest, JSON.stringify({ layers: [layer, { mediaType: 'application/vnd.ollama.image.template' }] }))
    const artifact = await resolveLocalArtifact('ollama://demo:latest', { OLLAMA_MODELS: store }, root)
    assert.equal(artifact.templateOrParameterOverlay, true)
    assert.deepEqual(await artifactIdentity(artifact), [{ sizeBytes: blob.length, sha256: digest }])
    const projector = { ...layer, mediaType: 'application/vnd.ollama.image.projector' }
    const original = JSON.stringify({ layers: [layer, projector] })
    const id = createHash('sha256').update(original).digest('hex')
    const nested = join(store, 'blobs', 'sha256-' + id)
    await writeFile(nested, original)
    const ref = { mediaType: 'application/vnd.docker.distribution.manifest.v2+json', digest: 'sha256:' + id, size: original.length }
    await writeFile(manifest, JSON.stringify({ layers: [layer, projector, ref] }))
    const resolveText = () => resolveLocalArtifact('ollama:demo', { OLLAMA_MODELS: store }, root, { textOnly: true })
    await assert.rejects(resolveLocalArtifact('ollama:demo', { OLLAMA_MODELS: store }, root), /auxiliary/)
    assert.equal((await resolveText()).path, artifact.path)
    const overlay = async (type, text) => {
      const digest = 'sha256:' + createHash('sha256').update(text).digest('hex')
      await writeFile(join(store, 'blobs', digest.replace(':', '-')), text)
      return { mediaType: 'application/vnd.ollama.image.' + type, digest, size: Buffer.byteLength(text) }
    }
    const direct = await overlay('template', '{{ .Prompt }}')
    const params = await overlay('params', '{"temperature":0,"top_k":20}')
    await writeFile(manifest, JSON.stringify({ layers: [layer, direct, params] }))
    assert.deepEqual((await resolveText()).samplingDefaults, { temperature: 0, top_k: 20 })
    for (const item of [await overlay('params', '{"stop":["a"]}'), await overlay('template', 'custom {{ .Prompt }}'),
      { ...params, size: 1 }]) {
      await writeFile(manifest, JSON.stringify({ layers: [layer, item] }))
      assert.equal((await resolveText()).samplingDefaults, undefined)
    }
    await writeFile(manifest, JSON.stringify({ layers: [layer, projector, ref] }))
    const listType = 'application/vnd.ollama.manifest.list.v2+json'
    const addIndex = async runner => {
      const list = JSON.stringify({ schemaVersion: 2, mediaType: listType,
        manifests: [{ mediaType: ref.mediaType, digest: ref.digest, runner, format: 'gguf' }] })
      const sha = createHash('sha256').update(list).digest('hex')
      const file = join(store, 'blobs', 'sha256-' + sha)
      await writeFile(file, list)
      const index = { mediaType: listType, digest: 'sha256:' + sha, size: list.length }
      await writeFile(manifest, JSON.stringify({ layers: [layer, projector, index, ref] }))
      return file
    }
    await addIndex('mlx')
    await assert.rejects(resolveText(), /manifest/)
    const index = await addIndex('llamacpp')
    assert.equal((await resolveText()).path, artifact.path)
    await writeFile(index, 'invalid')
    await assert.rejects(resolveText(), /manifest/)
    await writeFile(nested, original.replace('model', 'other'))
    await assert.rejects(resolveText(), /manifest identity/)
    await writeFile(manifest, JSON.stringify({ layers: [layer, { mediaType: 'application/vnd.ollama.image.adapter' }] }))
    await assert.rejects(resolveText(), /auxiliary/)
    await assert.rejects(resolveLocalArtifact('ollama:demo', { OLLAMA_MODELS: store }, root), /auxiliary/)
    await assert.rejects(resolveLocalArtifact('ollama:../demo', { OLLAMA_MODELS: store }, root), /identifier/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('split GGUF identities include every shard and reject incomplete sets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phx-shards-'))
  try {
    const first = join(root, 'model-00001-of-00002.gguf')
    const second = join(root, 'model-00002-of-00002.gguf')
    const common = { 'split.count': 2, 'split.tensors.count': 2 }
    await writeFile(first, gguf({ ...geometry('llama'), ...common, 'split.no': 0 }))
    await assert.rejects(resolveLocalArtifact(first))
    await writeFile(second, gguf({ ...common, 'split.no': 1 }))
    const artifact = await resolveLocalArtifact(first)
    assert.equal(artifact.paths.length, 2)
    assert.equal((await artifactIdentity(artifact)).length, 2)
    await assert.rejects(resolveLocalArtifact(second), /first standard shard/)
  } finally { await rm(root, { recursive: true, force: true }) }
})
