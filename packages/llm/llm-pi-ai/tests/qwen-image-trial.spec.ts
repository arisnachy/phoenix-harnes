import type { Context } from '@phoenix-ai/cordis'
import { expect, it, vi } from 'vitest'
import { installCodexImageGeneration } from '../src/image-generation.ts'

it('routes an explicit Qwen-Image request only through the Qwen GPU bridge', async () => {
  let execute: ((args: unknown, exec: unknown) => Promise<unknown>) | undefined
  const generateQwenTrialImage = vi.fn(async () => { throw new Error('Qwen GPU busy') })
  const fallback = vi.fn(() => { throw new Error('unexpected fallback') })
  const context = {
    tools: { register(d: { execute: typeof execute }) { execute = d.execute; return () => {} } },
    subprocess: {}, attachments: {},
    get() { return { generateQwenTrialImage, fluxGpuConfigured: () => true, generateFluxImage: fallback } },
  } as unknown as Context
  installCodexImageGeneration(context)
  if (!execute) throw new Error('Image tool missing')
  await expect(execute({ prompt: 'A blue cup', backend: 'qwen-image' }, {
    signal: new AbortController().signal,
    agent: { options: { provider: 'phoenix-local' } },
  })).rejects.toThrow('Qwen GPU busy')
  expect(generateQwenTrialImage).toHaveBeenCalledOnce()
  expect(fallback).not.toHaveBeenCalled()
})

it('prefers Qwen for an ordinary local request when the owner selects it', async () => {
  let execute: ((args: unknown, exec: unknown) => Promise<unknown>) | undefined
  const generateQwenTrialImage = vi.fn(async (_: { prompt: string }) => { throw new Error('preferred Qwen path') })
  const generateFluxImage = vi.fn(async () => { throw new Error('FLUX path') })
  const context = {
    tools: { register(d: { execute: typeof execute }) { execute = d.execute; return () => {} } },
    subprocess: {},
    attachments: {},
    get() { return { qwenImagePreferred: () => true, generateQwenTrialImage, fluxGpuConfigured: () => true, generateFluxImage } },
  } as unknown as Context
  installCodexImageGeneration(context)
  if (!execute) throw new Error('Image tool missing')
  const request = { signal: new AbortController().signal, agent: { options: { provider: 'phoenix-local' } } }
  await expect(execute({ prompt: 'A blue cup', backend: 'local' }, request)).rejects.toThrow('preferred Qwen path')
  expect(generateQwenTrialImage.mock.calls[0]?.[0].prompt).toMatch(/crisp edges/)
  expect(generateFluxImage).not.toHaveBeenCalled()
  for (const backend of ['flux', 'free', 'codex', 'auto']) {
    await expect(execute({ prompt: 'A blue cup', backend }, request)).rejects.toThrow('preferred Qwen path')
  }
  await expect(execute({ prompt: 'A blue cup', background: 'transparent' }, request)).rejects.toThrow('transparencia')
  expect(generateFluxImage).not.toHaveBeenCalled()
})

it('passes the current user photo directly to local Qwen, without trying a remote or text-only fallback', async () => {
  let execute: ((args: unknown, exec: unknown) => Promise<unknown>) | undefined
  const ref = { attachmentId: 'photo-fixture', mediaType: 'image/png', bytes: 8, width: 16, height: 16 }
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex')
  const generateQwenTrialImage = vi.fn(async (_: { reference?: Blob }) => { throw new Error('local edit reached') })
  const readImage = vi.fn(async (_: object) => ({ ref, data: bytes }))
  const ctx = {
    tools: { register(d: { execute: typeof execute }) { execute = d.execute; return () => {} } },
    subprocess: {},
    attachments: { readImage },
    get() { return { qwenImagePreferred: () => true, generateQwenTrialImage } },
  } as unknown as Context
  installCodexImageGeneration(ctx)
  if (!execute) throw new Error('Image tool missing')
  const events = [{ type: 'turn/start', data: {} }, { type: 'user/message', data: {
    source: { kind: 'user' }, content: [{ type: 'text', text: 'Hazme una caricatura anime a partir de esta foto.' },
      { type: 'image', attachment: ref }],
  } }]
  await expect(execute({ prompt: 'Make an anime portrait faithful to the current photo', backend: 'local' }, {
    signal: new AbortController().signal,
    agent: { options: { provider: 'phoenix-local' }, session: { header: {}, events } },
  })).rejects.toThrow('local edit reached')
  expect(readImage).toHaveBeenCalledOnce()
  const transferred = generateQwenTrialImage.mock.calls[0]?.[0].reference
  expect(transferred?.type).toBe('image/png')
  expect(Buffer.from(await transferred!.arrayBuffer())).toEqual(bytes)
})

it('advertises Qwen and checks live file presence even when the host arrives after registration', async () => {
  type Tool = { name: string; description: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }
  const tools = new Map<string, Tool>()
  const generate = vi.fn()
  const host: { inventory?: object } = {}
  const ctx = {
    tools: { register(tool: Tool) { tools.set(tool.name, tool); return () => {} } },
    subprocess: {}, attachments: {},
    get() { return host.inventory },
  } as unknown as Context
  installCodexImageGeneration(ctx)
  expect(tools.get('image_generation')?.description).toContain('Qwen-Image')
  expect(tools.get('image_generation')?.description).toContain('local_image_status')
  const status = tools.get('local_image_status')
  if (!status) throw new Error('Local image status tool missing')
  const exec = { signal: new AbortController().signal }
  await expect(status.execute({}, exec)).resolves.toMatchObject({ availability: 'host_unavailable' })
  host.inventory = {
    qwenImagePreferred: () => true,
    qwenImageTrialStatus: () => 'archivos_presentes',
    generateQwenTrialImage: generate,
  }
  await expect(status.execute({}, exec)).resolves.toMatchObject({
    model: 'Qwen-Image-2.1-Turbo Q5_K_S', preferred: true,
    availability: 'archivos_presentes', generationVerified: false,
  })
  host.inventory={ fluxImagePreferred:()=>true,fluxImageStatus:async()=> 'archivos_presentes',generateFluxImage:generate }
  await expect(status.execute({},exec)).resolves.toMatchObject({
    model:'FLUX.2 Klein 4B FP8',preferred:true,availability:'archivos_presentes',generationVerified:false,
  })
  host.inventory={ fluxImagePreferred:()=>true,fluxImageStatus:async()=> 'archivos_presentes',fluxImageModel:()=> 'FLUX.3 Image Klein 5.6B INT8',generateFluxImage:generate }
  await expect(status.execute({},exec)).resolves.toMatchObject({
    model:'FLUX.3 Image Klein 5.6B INT8',preferred:true,availability:'archivos_presentes',generationVerified:false,
  })
  expect(generate).not.toHaveBeenCalled()
})

it('keeps Qwen first for Windows local chat even without a saved preference, and does not fall back', async () => {
  const tools = new Map<string, (args: unknown, exec: unknown) => Promise<unknown>>()
  const qwen = vi.fn(async () => { throw new Error('Qwen GPU busy') })
  const flux = vi.fn(async () => { throw new Error('unexpected FLUX fallback') })
  const ctx = {
    tools: { register(tool: { name: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }) {
      tools.set(tool.name, tool.execute); return () => {}
    } },
    get: () => ({
      generateQwenTrialImage: qwen, fluxGpuConfigured: () => true, generateFluxImage: flux,
      localH3Configured: () => true,
    }),
  } as unknown as Context
  const platform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    installCodexImageGeneration(ctx)
    const generate = tools.get('image_generation')!
    const request = { signal: new AbortController().signal, agent: { options: { provider: 'phoenix-local' } } }
    await expect(generate({ prompt: 'Una taza azul', backend: 'flux' }, request)).rejects.toThrow('Qwen GPU busy')
    expect(qwen).toHaveBeenCalledOnce()
    expect(flux).not.toHaveBeenCalled()
    const events = [{ type: 'user/message', data: {
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Genera una imagen con FLUX.' }],
    } }]
    await expect(generate({ prompt: 'Una taza azul' }, {
      ...request, agent: { ...request.agent, session: { header: {}, events } },
    })).rejects.toThrow('unexpected FLUX fallback')
    expect(flux).toHaveBeenCalledOnce()
    const status = tools.get('local_video_status')!
    expect(status).toBeDefined()
    await expect(status({}, request)).resolves.toMatchObject({
      model: 'MiniMax H3', availability: 'archivos_presentes', generationVerified: false,
    })
    await expect(tools.get('local_image_status')!({}, request)).resolves.toMatchObject({ preferred: true })
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
})

it.each([
  ['Ken es un playmobil como la imagen pero su camisa es azul. Hay que crear la imgane de todos sus lados.', true, true],
  ['Dibujalo basandote en la foto que te mande; conserva la forma de la cabeza.', true, true],
  ['Make four angles of Ken like the attached image.', true, true],
  ['Haz a Ken como la imagen pero con la camisa azul.', false, true],
  ['Hazme una escena nueva de Ken con fondo naranja.', true, false],
  ['Haz a Ken sin usar la foto adjunta.', true, false],
] as const)('conditions the current human source without silently switching to text only: %s', async (request, attached, expectsSource) => {
  const tools = new Map<string, (args: unknown, exec: unknown) => Promise<unknown>>()
  const ref = { attachmentId: 'ken-source', mediaType: 'image/png', bytes: 8, width: 16, height: 16 }
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex')
  const readImage = vi.fn(async () => ({ ref, data: bytes }))
  const qwen = vi.fn(async (_: { reference?: Blob }) => { throw new Error('local Qwen reached') })
  const flux = vi.fn(async () => { throw new Error('must not change image engine') })
  const ctx = {
    tools: { register(tool: { name: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }) {
      tools.set(tool.name, tool.execute); return () => {}
    } },
    attachments: { readImage },
    get: () => ({ qwenImagePreferred: () => true, generateQwenTrialImage: qwen, generateFluxImage: flux }),
  } as unknown as Context
  installCodexImageGeneration(ctx)
  const events = [{ type: 'turn/start', data: {} }, { type: 'user/message', data: {
    source: { kind: 'user' }, content: [{ type: 'text', text: request },
      ...(attached ? [{ type: 'image', attachment: ref }] : [])],
  } }]
  const run = tools.get('image_generation')!({ prompt: 'Ken, four-view model sheet', backend: 'qwen-image' }, {
    signal: new AbortController().signal,
    agent: { options: { provider: 'phoenix-local' }, session: { header: {}, events } },
  })
  await expect(run).rejects.toThrow(expectsSource && !attached ? 'Adjunta la foto en este turno' : 'local Qwen reached')
  expect(flux).not.toHaveBeenCalled()
  expect(readImage).toHaveBeenCalledTimes(expectsSource && attached ? 1 : 0)
  expect(qwen).toHaveBeenCalledTimes(expectsSource && !attached ? 0 : 1)
  if (expectsSource && attached) {
    const blob = qwen.mock.calls[0]?.[0].reference
    expect(blob?.type).toBe('image/png')
    expect(Buffer.from(await blob!.arrayBuffer())).toEqual(bytes)
  } else if (!expectsSource) {
    expect(qwen.mock.calls[0]?.[0].reference).toBeUndefined()
  }
})
