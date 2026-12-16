import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { LocalModelCatalogEntry } from './types.js'

const weights = '103a11c94324029d8bae3f8152f30bba414730064cfb77438f8589db72e1aa85'
const projector = '6807ede61d570bb86ba34b756a0fa109edc33668604de867c6ea6d8f1d631903'
const repo = 'hf.co/prism-ml/Ternary-Bonsai-2.5-27B-GGUF'
const release = 'prism-b12368-cefef7c'

/** Resolve only the verified PQ2_0 pair. Never execute paths supplied by a manifest. */
export function prismFiles(id: string, local = process.env['LOCALAPPDATA'], root = process.env['OLLAMA_MODELS'] || join(homedir(), '.ollama', 'models')) {
  if (!local || !['ollama:' + repo, 'ollama:' + repo + ':latest'].some(tag => tag.toLowerCase() === id.toLowerCase())) return
  const executable = join(local, 'Phoenix', release, 'llama-server.exe')
  const model = join(root, 'blobs', 'sha256-' + weights)
  const vision = join(root, 'blobs', 'sha256-' + projector)
  try {
    if (!existsSync(executable)) return
    const manifest = JSON.parse(readFileSync(join(root, 'manifests', repo, 'latest'), 'utf8')) as { layers: { mediaType: string; digest: string }[] }
    const layers = manifest.layers.filter(l => !l.mediaType.endsWith('.license') && l.mediaType !== 'application/vnd.docker.distribution.manifest.v2+json')
    if (layers.length !== 2 || layers[0]?.mediaType !== 'application/vnd.ollama.image.model'
      || layers[0].digest !== 'sha256:' + weights || layers[1]?.mediaType !== 'application/vnd.ollama.image.projector'
      || layers[1].digest !== 'sha256:' + projector || statSync(model).size !== 7253354848 || statSync(vision).size !== 629246976) return
    return { executable, model, vision }
  } catch { return }
}

export function prismModel(entry: LocalModelCatalogEntry): LocalModelCatalogEntry | undefined {
  if (entry.backend !== 'ollama' || !prismFiles(entry.id)) return
  return { backend: 'llama-server', id: entry.id, displayName: entry.displayName, sha256: weights,
    modelFileName: 'Ternary-Bonsai-2.5-27B-PQ2_0.gguf', sourceUrl: 'https://huggingface.co/' + repo.slice(6),
    sizeBytes: 7882601824, estimatedRamBytes: 12 * 1024 ** 3, recommended: false,
    nativeContextWindow: 262144, contextWindow: 65536, maxTokens: 65535,
    capabilities: ['completion', 'tools', 'vision', 'thinking'] }
}
