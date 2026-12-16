import { expect, it, vi } from 'vitest'
import { prismFiles } from '../src/local-model/prism-runtime.ts'

const files = vi.hoisted(() => ({ existsSync: vi.fn(() => true), readFileSync: vi.fn(), statSync: vi.fn() }))
vi.mock('node:fs', () => files)
const id = 'ollama:hf.co/prism-ml/Ternary-Bonsai-2.5-27B-GGUF:latest'
const pair = [
  { mediaType: 'application/vnd.ollama.image.model', digest: 'sha256:103a11c94324029d8bae3f8152f30bba414730064cfb77438f8589db72e1aa85' },
  { mediaType: 'application/vnd.ollama.image.license' },
  { mediaType: 'application/vnd.ollama.image.projector', digest: 'sha256:6807ede61d570bb86ba34b756a0fa109edc33668604de867c6ea6d8f1d631903' },
  { mediaType: 'application/vnd.docker.distribution.manifest.v2+json' },
]

it('routes only the exact installed weight and projector pair', () => {
  files.readFileSync.mockReturnValue(JSON.stringify({ layers: pair }))
  files.statSync.mockReturnValueOnce({ size: 7253354848 }).mockReturnValueOnce({ size: 629246976 })
  expect(prismFiles(id, 'local', 'root')?.model).toContain('sha256-103a11')
  expect(prismFiles(id, 'local', 'root')).toBeUndefined()
  expect(prismFiles(id + '-other', 'local', 'root')).toBeUndefined()
  files.readFileSync.mockReturnValue(JSON.stringify({ layers: pair.slice(0, 2) }))
  expect(prismFiles(id, 'local', 'root')).toBeUndefined()
})
