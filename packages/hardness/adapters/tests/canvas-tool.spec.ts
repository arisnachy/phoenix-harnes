import { CallId } from '@phoenix-ai/dsh-llm'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@phoenix-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { createPhoenixCanvasTool, createPhoenixWebsitePreviewTool, PHOENIX_CANVAS_MIME } from '../src/canvas-tool.ts'
import { inspectWebsiteAgentReadiness } from '../src/website-agent-readiness.ts'

function execution(onConclude: () => void = () => {}): ToolRunContext {
  const callId = CallId('canvas-1')
  return {
    callId,
    rootCallId: callId,
    name: 'phoenix_canvas',
    arguments: {},
    token: Symbol('canvas-tool') as never,
    signal: new AbortController().signal,
    deferContext: () => {},
    concludeTurn: onConclude,
  }
}

describe('phoenix_canvas tool', () => {
  it('emits an interactive Phoenix-side canvas artifact', async () => {
    const tool = createPhoenixCanvasTool()
    const args = {
      title: 'Floral dream',
      html: '<canvas id="art"></canvas><script>document.body.dataset.ready="1"</script>',
      interactive: true,
    }

    const value = await tool.execute(args, execution()) as { artifactId: string; title: string }
    expect(value).toEqual({
      artifactId: 'phoenix-canvas:canvas-1',
      title: 'Floral dream',
    })

    expect(tool.output.presentationMeta?.(args, value as never)).toEqual({
      artifact: {
        id: 'phoenix-canvas:canvas-1',
        mime: PHOENIX_CANVAS_MIME,
        title: 'Floral dream',
        data: args.html,
        executable: true,
      },
    })
  })

  it('makes the in-Phoenix canvas contract explicit to the model', () => {
    const tool = createPhoenixCanvasTool()
    expect(tool.name).toBe('phoenix_canvas')
    expect(tool.description).toContain('even without an explicit HTML request')
    expect(tool.description).toContain('use plain text for ordinary conversation')
    expect(tool.description).toContain('directly inside Phoenix')
    expect(tool.description).toContain('inside the chat conversation')
    expect(tool.description).toContain('NEVER use phoenix_canvas for an ordinary chart')
    expect(tool.description).toContain('.canvas.tsx')
    expect(tool.description).toContain('delivery completes the request')
    expect(tool.description).toContain('without model calls')
    expect(tool.description).toContain('component=scale_form')
    expect(tool.description).toContain('component=spreadsheet')
    expect(tool.description).toContain('do not claim full XLSX support')
    expect(tool.parameters).toEqual(expect.objectContaining({
      type: 'object',
      required: ['title', 'html'],
    }))
  })

  it('finishes a preview turn immediately instead of launching model-side reviews', async () => {
    const concludeTurn = vi.fn()
    await createPhoenixCanvasTool().execute({ title: 'Demo', html: '<form><input></form>' }, execution(concludeTurn))
    expect(concludeTurn).toHaveBeenCalledOnce()
  })

  it('continues only for explicitly requested follow-up work', async () => {
    const concludeTurn = vi.fn()
    await createPhoenixCanvasTool().execute({
      title: 'Save after showing', html: '<h1>Preview</h1>', continueAfterDisplay: true,
    }, execution(concludeTurn))
    expect(concludeTurn).not.toHaveBeenCalled()
  })

  it('does not conclude a failed canvas validation', async () => {
    const concludeTurn = vi.fn()
    await expect(createPhoenixCanvasTool().execute({ title: 'Demo', html: '' }, execution(concludeTurn))).rejects.toThrow('html must be a non-empty string')
    expect(concludeTurn).not.toHaveBeenCalled()
  })

  it('supports a static canvas when interaction is explicitly disabled', async () => {
    const tool = createPhoenixCanvasTool()
    const args = { title: 'Report', html: '<h1>Ready</h1>', interactive: false }
    const value = await tool.execute(args, execution()) as { artifactId: string; title: string }
    expect(tool.output.presentationMeta?.(args, value as never)).toMatchObject({
      artifact: { executable: false },
    })
  })
})

describe('professional website preview', () => {
  it('returns actual static readiness evidence without claiming public discovery or visual review', async () => {
    const html = '<html lang="es"><head><title>Bruma</title><meta name="description" content="Café"></head>'
      + '<body><main><h1>Bruma Café</h1><p>Menú local</p><a href="#menu">Ver menú</a></main>'
      + '<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebPage","name":"Bruma"}</script></body></html>'
    const tool = createPhoenixCanvasTool()
    const args = { title: 'Bruma', html, purpose: 'website' }
    const result = await tool.execute(args, execution())
    expect(result).toMatchObject({
      visualQualityVerified: false, agentReadabilityVerified: true, publicDiscoveryVerified: false,
      agentActionsVerified: false, agentReadiness: { available: true, staticIssues: [], structuredData: {
        documents: 1, parseable: 1, schemaOrgCandidates: 1, invalid: 0,
      }, canonical: 'absent', noindex: false, declaredForms: 0 },
    })
    expect(tool.output.presentationMeta?.(args, result as never)).toMatchObject({ artifact: { data: html } })
  })

  it('identifies inaccessible static content and invalid data without executing authored scripts', async () => {
    const html = '<html lang="es"><head><title>Bruma</title><meta name="description" content="Café">'
      + '<meta name="robots" content="noindex"></head><body><main hidden><h1>Hidden</h1><p>Hidden</p></main>'
      + '<a href="/unknown"></a><form toolname="book" tooldescription="Book"></form>'
      + '<script>document.querySelector("main").hidden=false</script><script type="application/ld+json">not json</script>'
      + '</body></html>'
    const result = await createPhoenixCanvasTool().execute({ title: 'Bruma', html, purpose: 'website' }, execution())
    expect(result).toMatchObject({ agentReadabilityVerified: false, publicDiscoveryVerified: false,
      agentActionsVerified: false, agentReadiness: { available: true, noindex: true, declaredForms: 1,
        webMcpAnnotatedForms: 1, structuredData: { invalid: 1 },
        staticIssues: ['hidden-static-main', 'missing-static-heading', 'unlabelled-static-links'],
      } })
  })

  it('does not treat a website presentation as completed visual review', async () => {
    const concludeTurn = vi.fn()
    const value = await createPhoenixCanvasTool().execute({
      title: 'Clinic', html: '<main><h1>Clinic</h1></main>', purpose: 'website',
    }, execution(concludeTurn))
    expect(concludeTurn).not.toHaveBeenCalled()
    expect(value).toMatchObject({ visualQualityVerified:false,agentReadabilityVerified:false,
      publicDiscoveryVerified:false,agentActionsVerified:false })
  })

  it('declines enormous markup before constructing an unbounded DOM tree', () => {
    const receipt = inspectWebsiteAgentReadiness('<span></span>'.repeat(50_001))
    expect(receipt).toMatchObject({ available: false, localAgentReadable: false, staticIssues: ['static-audit-markup-limit'] })
    expect(inspectWebsiteAgentReadiness('<div>'.repeat(100_001))).toMatchObject({ available: false, staticIssues: ['static-audit-markup-limit'] })
  })

  it('rejects unresolved image placeholders before publishing', async () => {
    const concludeTurn = vi.fn()
    await expect(createPhoenixCanvasTool().execute({
      title: 'Site', html: '<img src="phoenix-image:1" alt="Coffee">', purpose: 'website',
    }, execution(concludeTurn))).rejects.toThrow('image')
    expect(concludeTurn).not.toHaveBeenCalled()
  })
})

describe('website image admission', () => {
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMncAAAAASUVORK5CYII=', 'base64')
  const attachment = { attachmentId: 'fixture-image', mediaType: 'image/png', bytes: data.length, width: 1, height: 1 }
  const block = { type: 'image', attachment }
  const userImage = { type: 'user/message', data: { source: { kind: 'user' }, content: [block] } }
  const turn = { type: 'turn/start' }
  const run = (events: unknown[]): ToolRunContext => ({
    ...execution(), agent: { session: { events }, ctx: { get: () => undefined } } as unknown as NonNullable<ToolRunContext['agent']>,
  })
  const args = {
    title: 'Coffee shop', purpose: 'website',
    html: '<main><img src="phoenix-image:1" alt="Coffee shop photograph"></main>',
  }

  it('embeds actual verified current-turn bytes in the presentation, not a path', async () => {
    const reader = vi.fn(async () => ({ ref: attachment, data }))
    const tool = createPhoenixCanvasTool(reader as unknown as NonNullable<Parameters<typeof createPhoenixCanvasTool>[0]>)
    const value = await tool.execute(args, run([turn, userImage]))
    expect(reader).toHaveBeenCalledOnce()
    expect(tool.output.presentationMeta?.(args, value as never)).toMatchObject({
      artifact: { data: '<main><img src="data:image/png;base64,' + data.toString('base64') + '" alt="Coffee shop photograph"></main>' },
    })
    expect(value).toMatchObject({ visualQualityVerified: false, imageReceipts: [expect.stringMatching(/^1:[a-f0-9]{64}$/)] })
  })

  it('ignores past turns and rejects failed or unrelated tool images', async () => {
    const reader = vi.fn(async () => ({ ref: attachment, data }))
    const tool = createPhoenixCanvasTool(reader as unknown as NonNullable<Parameters<typeof createPhoenixCanvasTool>[0]>)
    await expect(tool.execute(args, run([userImage, turn]))).rejects.toThrow('image')
    await expect(tool.execute(args, run([userImage]))).rejects.toThrow('image')
    await expect(tool.execute(args, run([turn, { type: 'tool/result', data: {
      error: true, message: { source: { callId: 'failed' }, content: [{ content: [block] }] },
    } }]))).rejects.toThrow('image')
    expect(reader).not.toHaveBeenCalled()
  })

  it('includes images from a successful native image_generation call in this turn', async () => {
    const reader = vi.fn(async () => ({ ref: attachment, data }))
    const tool = createPhoenixCanvasTool(reader as unknown as NonNullable<Parameters<typeof createPhoenixCanvasTool>[0]>)
    const value = await tool.execute(args, run([turn,
      { type: 'tool/call', data: { callId: 'image-1', name: 'image_generation' } },
      { type: 'tool/result', data: { message: { source: { callId: 'image-1' }, content: [{ content: [block] }] } } },
    ]))
    expect(value).toMatchObject({ imageReceipts: [expect.stringMatching(/^1:[a-f0-9]{64}$/)] })
  })

  it('rejects a receipt whose bytes or type do not match', async () => {
    const reader = vi.fn(async () => ({ ref: { ...attachment, mediaType: 'image/jpeg' }, data }))
    const tool = createPhoenixCanvasTool(reader as unknown as NonNullable<Parameters<typeof createPhoenixCanvasTool>[0]>)
    await expect(tool.execute(args, run([turn, userImage]))).rejects.toThrow('receipt')
    const corruptReader = async () => ({ ref: attachment, data: Buffer.alloc(data.length) })
    const corrupt = createPhoenixCanvasTool(corruptReader as unknown as NonNullable<Parameters<typeof createPhoenixCanvasTool>[0]>)
    await expect(corrupt.execute(args, run([turn, userImage]))).rejects.toThrow('image')
  })
})

it('previews native workspace HTML even if the general Canvas tool is unavailable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'phoenix-site-'))
  const outside = mkdtempSync(join(tmpdir(), 'phoenix-outside-'))
  try {
    const source = '<html lang="es"><head><title>Native site</title><meta name="description" content="Local site"></head>'
      + '<body><main><h1>Original site</h1></main></body></html>'
    writeFileSync(join(root, 'index.html'), source)
    writeFileSync(join(outside, 'private.html'), source)
    const conclude = vi.fn()
    const exec = { ...execution(conclude),
      agent: { session: { header: { cwd: root }, events: [] } } as unknown as NonNullable<ToolRunContext['agent']>,
    }
    const args = { title: 'Native site', file_path: 'index.html' }
    const tool = createPhoenixWebsitePreviewTool()
    const value = await tool.execute(args, exec)
    expect(value).toMatchObject({
      agentReadabilityVerified: true, publicDiscoveryVerified: false, agentActionsVerified: false,
      agentReadiness: { staticIssues: [] },
    })
    expect(tool.output.presentationMeta?.(args, value as never)).toMatchObject({
      artifact: { mime: 'application/vnd.phoenix.website+html', data: source },
    })
    expect(conclude).not.toHaveBeenCalled()
    await expect(tool.execute({ ...args, file_path: join(outside, 'private.html') }, exec)).rejects.toThrow()
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})
