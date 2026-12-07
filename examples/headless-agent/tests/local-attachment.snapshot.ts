/** Keyless final transcript and page cursor from an assembled local example. */
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { runLoaderSmoke } from '@phoenix-ai/dsh-loader-smoke'

const file = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))
const bin = file('./fixtures/local-attachment-driver.mjs')

it('replays a bounded attachment turn using the exact cursor from Phoenix Local', async () => {
  const { stdout, stderr } = await runLoaderSmoke({
    label: 'Phoenix Local attachment cursor',
    tempDirPrefix: 'phoenix-local-attachment-example-',
    binScript: bin,
    libBinScript: bin,
    configPath: file('../local-attachment.cordis.yml'),
    tsconfigPath: file('../../../tsconfig.json'),
    env: { DSH_TELEMETRY_DISABLED: '1', PHOENIX_TOKEN_AUDIT: '0' },
  })
  expect(stderr).toBe('')
  expect(JSON.parse(stdout)).toMatchObject({ provider: 'phoenix-local', answer: 'ATTACHMENT_REVIEWED_C7', result: 'completed' })
  expect(JSON.parse(stdout)).toMatchInlineSnapshot(`
    {
      "answer": "ATTACHMENT_REVIEWED_C7",
      "provider": "phoenix-local",
      "requests": [
        {
          "cursor": null,
          "hasEvidence": false,
          "hasEvidenceInUser": false,
        },
        {
          "cursor": "read_attachment_page({"fileIndex":2,"offset":510})",
          "hasEvidence": false,
          "hasEvidenceInUser": false,
        },
        {
          "cursor": "read_attachment_page({"fileIndex":2,"offset":510})",
          "hasEvidence": true,
          "hasEvidenceInUser": false,
        },
      ],
      "result": "completed",
      "tools": [
        "tool_search",
        "read_attachment_page",
      ],
    }
  `)
})

it('shares the preview budget across several long text attachments', async () => {
  const configPath = file('../local-attachment.cordis.yml')
  const { stdout, stderr } = await runLoaderSmoke({
    label: 'Phoenix Local multiple attachments',
    tempDirPrefix: 'phoenix-local-attachment-example-',
    binScript: bin,
    libBinScript: bin,
    configPath,
    binArgs: [configPath, 'multiple'],
    tsconfigPath: file('../../../tsconfig.json'),
    env: { DSH_TELEMETRY_DISABLED: '1', PHOENIX_TOKEN_AUDIT: '0' },
  })
  expect(stderr).toBe('')
  const result: unknown = JSON.parse(stdout)
  expect(result).toMatchObject({
    provider: 'phoenix-local', result: 'completed', answer: 'ATTACHMENT_REVIEWED_C7',
    requests: [
      { cursor: null, hasEvidenceInUser: false, hasEvidence: false },
      { cursor: 'read_attachment_page({"fileIndex":2,"offset":126})', hasEvidenceInUser: false, hasEvidence: false },
      { cursor: 'read_attachment_page({"fileIndex":2,"offset":126})', hasEvidenceInUser: false, hasEvidence: true },
    ],
  })
  expect(result).toMatchInlineSnapshot(`
    {
      "answer": "ATTACHMENT_REVIEWED_C7",
      "provider": "phoenix-local",
      "requests": [
        {
          "cursor": null,
          "hasEvidence": false,
          "hasEvidenceInUser": false,
        },
        {
          "cursor": "read_attachment_page({"fileIndex":2,"offset":126})",
          "hasEvidence": false,
          "hasEvidenceInUser": false,
        },
        {
          "cursor": "read_attachment_page({"fileIndex":2,"offset":126})",
          "hasEvidence": true,
          "hasEvidenceInUser": false,
        },
      ],
      "result": "completed",
      "tools": [
        "tool_search",
        "read_attachment_page",
      ],
    }
  `)
})
