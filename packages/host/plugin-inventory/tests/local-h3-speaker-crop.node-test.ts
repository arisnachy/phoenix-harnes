import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { findH3SpeakerCrop } from '../src/local-h3-local-vision.ts'

const selectedModelId = 'strata:qwen4-test'
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000004000000040008060000001f15c489', 'hex')
const input = { png, sha: createHash('sha256').update(png).digest('hex'), speaker: 'Ana', traits: 'Adult, green coat and blue ribbon.' }
const manager = {
  snapshot: () => ({ phase: 'running', selectedModelId }),
  selectedModelMetadata: () => ({ backend: 'strata', id: selectedModelId, vision: true }),
  waitForMediaRestore: async () => {},
}
const common = { baseURL: 'http://127.0.0.1:17842/v1', manager, mediaLeaseReleased: () => true }
const answer = (content: object): typeof fetch => async () =>
  Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] })
const signal = new AbortController().signal

test('only returns a CPU crop of the original group image at an exact bounded, unambiguous box', async () => {
  const result = await findH3SpeakerCrop(input, { ...common, fetcher: answer({ match: 'unique', speaker: 'Ana', box: [.1, .2, .3, .6] }),
    cropPng: async (original, rect) => {
      assert.equal(original, png)
      assert.deepEqual(rect, { left: 102, top: 204, width: 206, height: 411 })
      const crop = Buffer.from(png)
      crop.writeUInt32BE(rect.width, 16); crop.writeUInt32BE(rect.height, 20)
      return crop
    } }, signal)
  assert.equal(result?.speaker, 'Ana')
  assert.equal(result?.sourceSha, input.sha)
})

test('does not crop ambiguous, ungrounded, other-person or scene-wide results', async () => {
  for (const data of [
    { match: 'ambiguous', speaker: 'Ana', box: [.1, .2, .3, .6] },
    { match: 'unique', speaker: 'Otra', box: [.1, .2, .3, .6] },
    { match: 'unique', speaker: 'Ana', box: [-.1, .2, .3, .6] },
    { match: 'unique', speaker: 'Ana', box: [0, 0, 1, 1] },
  ]) {
    let attempts = 0
    assert.equal(await findH3SpeakerCrop(input, { ...common, fetcher: answer(data),
      cropPng: async () => { attempts++; return png } }, signal), undefined)
    assert.equal(attempts, 0)
  }
})
