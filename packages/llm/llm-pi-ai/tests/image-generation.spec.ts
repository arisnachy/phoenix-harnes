import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@phoenix-ai/cordis'
import type { StoredImageAttachment, ImageMediaType, ImageAttachmentRef } from '@phoenix-ai/dsh-attachment'
import { describe, expect, it, vi } from 'vitest'
import * as officialH3Skill from '../src/local-h3-official-skill.ts'
import { spawnSubprocess } from '../../../subprocess/subprocess-local/src/spawn.ts'
import {
  classifyCodexImageFailure,
  codexImageInvocation,
  resolveNativeCodexImageLauncher,
  codexDoctorSupportsImageGeneration,
  imageGenerationToolDescription,
  clinicalRasterPrompt,
  clinicalSourceCanvas,
  clinicalSourceBackendOrder,
  latestClinicalSourceReference,
  requestsMedicalSourceFidelity,
  imageGenerationBackendOrder,
  profileImageBackendOrder,
  latestProfileReference,
  codexProfileReferenceExtension,
  requestsProfileLikeness,
  KIRA_TEAM_STYLE,
  freeImageProviderOrder,
  installCodexImageGeneration,
  materializeGeneratedImageInWorkspace,
  selectFreshGeneratedImage,
  selectImageGenerationBackend,
} from '../src/image-generation.ts'

type CapturedImageTool = {
  readonly timeoutMs: number
  readonly execute: (args: unknown, exec: {
    readonly signal: AbortSignal
    readonly agent?: {
      readonly options: { readonly provider?: string }
      readonly session?: {
        readonly header: { readonly cwd?: string }
        readonly events?: readonly { readonly type: string; readonly data: unknown }[]
      }
    }
  }) => Promise<unknown>
  readonly output: {
    readonly schema: {
      readonly properties: Record<string, unknown>
      readonly required: readonly string[]
    }
    readonly presentationMeta?: (args: unknown, value: unknown) => unknown
  }
}

describe('adult-oriented image generation tool guidance', () => {
  it('allows eligible mature visual art requests while preserving provider limits and consent', () => {
    expect(imageGenerationToolDescription).toContain('consensual adult-oriented art')
    expect(imageGenerationToolDescription).toContain('selected provider supports that content')
    expect(imageGenerationToolDescription).toContain('non-consensual intimate images')
  })
})

describe('source-grounded clinical image generation', () => {
  it('requires source interpretation before medical explanatory artwork', () => {
    expect(imageGenerationToolDescription).toContain('first read the original source')
    expect(imageGenerationToolDescription).toContain('Never substitute generic normal anatomy')
    expect(imageGenerationToolDescription).toContain('A conceptual 3D atlas must be labelled illustrative')
  })
})

describe('Codex profile reference after attachment normalization', () => {
  function stored(
    type: ImageMediaType,
    bytes: readonly number[],
    declaredBytes?: number,
  ): StoredImageAttachment {
    const data = new Uint8Array(bytes)
    return {
      ref: {
        attachmentId: 'sha256:test' as StoredImageAttachment['ref']['attachmentId'],
        mediaType: type,
        bytes: declaredBytes ?? data.byteLength,
        width: 768,
        height: 768,
        name: 'referencia-original-del-usuario.webp',
      },
      data,
    }
  }

  it('accepts verified WebP input and normalized PNG/JPEG even with .webp upload name', () => {
    const webp = [82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]
    const png = [137, 80, 78, 71, 13, 10, 26, 10]
    const jpeg = [255, 216, 255, 224]
    expect(codexProfileReferenceExtension(stored('image/webp', webp))).toBe('.webp')
    expect(codexProfileReferenceExtension(stored('image/png', png))).toBe('.png')
    expect(codexProfileReferenceExtension(stored('image/jpeg', jpeg))).toBe('.jpg')
  })

  it('rejects corrupted, mislabeled, oversized, empty or inconsistent attachments', () => {
    const webp = [82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]
    expect(() => codexProfileReferenceExtension(stored('image/jpeg', webp))).toThrow('no coincide')
    expect(() => codexProfileReferenceExtension(stored('image/webp', [1, 2, 3, 4]))).toThrow('no coincide')
    expect(() => codexProfileReferenceExtension(stored('image/webp', webp, 999))).toThrow('no coincide')
    expect(() => codexProfileReferenceExtension(stored('image/webp', []))).toThrow('vacía')
    const oversized = stored('image/webp', webp)
    const tooBig = { ...oversized, data: new Uint8Array(8 * 1024 * 1024 + 1) }
    expect(() => codexProfileReferenceExtension(tooBig)).toThrow('8 MB')
  })
})

describe('current-turn private photo binding for Codex image tools', () => {
  const original = {
    attachmentId: 'sha256:portrait',
    mediaType: 'image/webp',
    bytes: 100,
    width: 768,
    height: 768,
    name: 'referencia-original-del-usuario.webp',
  }
  const photoMessage = {
    type: 'user/message',
    data: {
      source: { kind: 'user' },
      content: [
        { type: 'image', attachment: original },
        { type: 'text', text: 'Dame una imagen mía en una ciudad futurista tipo Kira' },
      ],
    },
  }

  it('uses only the opted-in original photo in this turn', () => {
    const current = [
      { type: 'turn/start', data: {} },
      photoMessage,
      { type: 'tool/call', data: {} },
    ]
    expect(latestProfileReference(current)).toEqual(original)
    expect(latestProfileReference([
      ...current,
      { type: 'turn/start', data: {} },
      { type: 'user/message', data: { source: { kind: 'user' }, content: [] } },
    ])).toBeUndefined()
    expect(latestProfileReference([
      { type: 'turn/start', data: {} },
      { type: 'user/message', data: {
        source: { kind: 'user' },
        content: [{ type: 'image', attachment: { ...original, name: 'other.webp' } }],
      } },
    ])).toBeUndefined()
  })

  it("distinguishes the user's likeness from possessions", () => {
    expect(requestsProfileLikeness('Dame una imagen mía en París')).toBe(true)
    expect(requestsProfileLikeness('Dame una imagen de mí en Nueva York')).toBe(true)
    expect(requestsProfileLikeness('crea una iagen mia como personae anime tipo ciberpunk')).toBe(true)
    expect(requestsProfileLikeness('Transforma mi foto en un personaje anime')).toBe(true)
    expect(requestsProfileLikeness('Dame una imagen de mi casa')).toBe(false)
    expect(requestsProfileLikeness('Dame una imagen de Kira')).toBe(false)
  })
  it('specifies the science-fiction team visual language rather than a photo filter', () => {
    expect(KIRA_TEAM_STYLE).toContain('futuristic city')
    expect(KIRA_TEAM_STYLE).toContain('holograms')
    expect(KIRA_TEAM_STYLE).toContain('NOT')
  })
})

describe('source-fidelity clinical image bridge', () => {
  const study = {
    attachmentId: 'sha256:medical-scan-illustrative',
    mediaType: 'image/png',
    width: 448,
    height: 447,
    bytes: 101,
    name: 'tc-axial-arterias.png',
  }
  const userMessage = { type: 'user/message', data: {
    source: { kind: 'user' },
    content: [
      { type: 'text', text: 'Genera una imagen fiel a este estudio de TC axial, con las ramas arteriales observadas.' },
      { type: 'image', attachment: study },
    ],
  } }
  it('binds only an image in the current human turn and never a previous scan or profile photo', () => {
    expect(latestClinicalSourceReference([
      { type:'turn/start', data:{} }, userMessage, { type:'tool/call', data:{} },
    ])).toEqual(study)
    expect(latestClinicalSourceReference([
      userMessage, { type:'turn/start', data:{} }, { type:'user/message', data:{ source:{ kind:'user' }, content:[] } },
    ])).toBeUndefined()
    expect(latestClinicalSourceReference([{ type:'turn/start', data:{} }, { type:'user/message', data:{
      source:{ kind:'user' },content:[{ type:'image',attachment:{ ...study,name:'referencia-original-del-usuario.webp' } }],
    } }])).toBeUndefined()
    expect(latestClinicalSourceReference([{ type:'turn/start',data:{} },{ type:'user/message',data:{
      source:{ kind:'tool' },content:[{ type:'image',attachment:study }],
    } }])).toBeUndefined()
  })
  it('recognizes abdominal CT vessel briefs and preserves image plane, labels and scale limits',()=>{
    const prompt = clinicalRasterPrompt('TC axial del abdomen: arterias hepáticas AHD, AHI, TC, AGI y AE',true)
    expect(prompt).toContain('FUENTE VISUAL OBLIGATORIA')
    expect(prompt).toContain('bifurcaciones')
    expect(prompt).toContain('abreviaturas')
    expect(prompt).toContain('pixel spacing DICOM')
    expect(prompt).toContain('ATLAS')
    expect(prompt).toContain('no visible')
    expect(prompt).toContain('AHD, AHI, TC, AGI y AE')
    expect(requestsMedicalSourceFidelity('Sé fiel a esta imagen del estudio','Imagen de vasos hepáticos')).toBe(true)
    expect(requestsMedicalSourceFidelity('Genera una imagen anatómica genérica','Lámina del corazón')).toBe(false)
    expect(requestsMedicalSourceFidelity('Igual a la imagen adjunta','Una bicicleta roja')).toBe(false)
    expect(clinicalSourceCanvas(448,447)).toBe('1024x1024')
    expect(clinicalSourceCanvas(1200,700)).toBe('1536x1024')
    expect(clinicalSourceCanvas(500,900)).toBe('1024x1536')
    expect(()=>clinicalSourceCanvas(0,500)).toThrow(/dimensions/)
    expect(clinicalSourceBackendOrder('auto')).toEqual(['codex','local'])
    expect(clinicalSourceBackendOrder('local')).toEqual(['local'])
    expect(()=>clinicalSourceBackendOrder('free')).toThrow(/solo texto/)
  })
  it('passes the ORIGINAL current-turn CT pixels to local image edits without text-only fallback',async()=>{
    const folder=await mkdtemp(join(tmpdir(),'phoenix-clinical-img-test-'))
    const urlWas=process.env.PHOENIX_IMAGE_LOCAL_BASE_URL
    const modelWas=process.env.PHOENIX_IMAGE_LOCAL_MODEL
    process.env.PHOENIX_IMAGE_LOCAL_BASE_URL='http://127.0.0.1:9898/v1'
    process.env.PHOENIX_IMAGE_LOCAL_MODEL='clinical-edit-fixture'
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l0cAAAAASUVORK5CYII=','base64')
    const ref={ ...study,bytes:png.length }
    const events=[{ type:'turn/start',data:{} },{ type:'user/message',data:{
      source:{ kind:'user' },content:[
        { type:'image',attachment:ref },
        { type:'text',text:'Genera imagen fiel al estudio adjunto de TC axial con vasos hepáticos y etiquetas AHD AHI TC AGI AE' },
      ],
    } }]
    let tool:CapturedImageTool | undefined
    const calls:Array<{ url:string;body:FormData;redirect?:RequestRedirect }>=[]
    vi.stubGlobal('fetch',vi.fn(async(url:RequestInfo|URL,init?:RequestInit)=>{
      const address=typeof url==='string'?url:url instanceof URL?url.href:url.url
      if(!(init?.body instanceof FormData))throw Error('Must forward study pixels as multipart')
      calls.push({ url:address,body:init.body,redirect:init.redirect ?? 'follow' })
      return new Response(JSON.stringify({ data:[{ b64_json:png.toString('base64') }] }),{
        status:200,headers:{ 'content-type':'application/json' },
      })
    }))
    try{
      const context={
        tools:{ register(d:CapturedImageTool){tool=d;return()=>{}} },
        subprocess:{ async resolveExecutable(){throw Error('Codex must not be launched for local-only reference test')} },
        attachments:{
          async readImage(attachment:{ attachmentId:string }){
            return { ref:attachment.attachmentId===ref.attachmentId?ref:{ ...ref,attachmentId:'sha256:generated' },data:png }
          },
          async saveImage(){return { ...ref,attachmentId:'sha256:generated',name:'clinical-result.png' }},
        },
      } as unknown as Context
      installCodexImageGeneration(context)
      if(tool===undefined)throw Error('Image tool not registered')
      const execution={
        signal:new AbortController().signal,
        agent:{ options:{ provider:'fixture' },session:{ header:{ cwd:folder },events } },
      }
      if (process.platform === 'win32') {
        await expect(tool.execute({ prompt:'TC axial, arterias hepáticas',backend:'local' },{
          ...execution,agent:{ ...execution.agent,options:{ provider:'phoenix-local' } },
        })).rejects.toThrow(/Qwen-Image/)
        expect(calls).toHaveLength(0)
      }
      const generated=await tool.execute({ prompt:'Ilustración fiel de TC axial abdominal con arterias hepáticas',backend:'local' },execution)
      expect(generated).toMatchObject({ provider:'local' })
      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe('http://127.0.0.1:9898/v1/images/edits')
      expect(calls[0]?.redirect).toBe('error')
      expect(calls[0]?.body.get('size')).toBe('1024x1024')
      expect(calls[0]?.body.get('prompt')).toContain('FUENTE VISUAL OBLIGATORIA')
      const forwarded=calls[0]?.body.get('image')
      expect(forwarded).toBeInstanceOf(Blob)
      expect(Buffer.from(await (forwarded as Blob).arrayBuffer())).toEqual(png)
      expect((forwarded as File).name).toBe('clinical-study.png')
      await expect(tool.execute({ prompt:'TC axial, arterias hepáticas',backend:'free' },execution))
        .rejects.toThrow(/solo texto/)
      expect(calls).toHaveLength(1)
      await expect(tool.execute({ prompt:'TC axial, arterias hepáticas',backend:'local' },{
        ...execution,agent:{ ...execution.agent,session:{ ...execution.agent.session,events:[
          { type:'turn/start',data:{} },{ type:'user/message',data:{
            source:{ kind:'user' },content:[{ type:'text',text:'Hazlo fiel al estudio adjunto de TC axial' }],
          } },
        ] } },
      })).rejects.toThrow(/adjunta el estudio medico original/)
      expect(calls).toHaveLength(1)
    }finally{
      vi.unstubAllGlobals()
      if(urlWas===undefined)delete process.env.PHOENIX_IMAGE_LOCAL_BASE_URL
      else process.env.PHOENIX_IMAGE_LOCAL_BASE_URL=urlWas
      if(modelWas===undefined)delete process.env.PHOENIX_IMAGE_LOCAL_MODEL
      else process.env.PHOENIX_IMAGE_LOCAL_MODEL=modelWas
      await rm(folder,{ recursive:true,force:true })
    }
  })
})

describe('Codex image generation bridge', () => {
  it('launches npm/pnpm Windows Codex shims with cmd /d /s /c and retains stdin prompt separation', () => {
    const tail = ['exec','--ignore-user-config','--ephemeral','--skip-git-repo-check',
      '--enable','image_generation','-s','workspace-write','-']
    const cmd = codexImageInvocation('C:\\Program Files\\nodejs\\codex.cmd', tail, 'win32')
    expect(cmd.windowsVerbatimArguments).toBe(true)
    expect(cmd.argv.slice(1, 4)).toEqual(['/d', '/s', '/c'])
    expect(cmd.argv[4]).toBe('""C:\\Program Files\\nodejs\\codex.cmd" ' + tail.join(' ') + '"')
    expect(cmd.argv[4]).not.toContain('test image')
    expect(codexImageInvocation('C:\\codex\\codex.exe', tail, 'win32')).toEqual({
      argv: ['C:\\codex\\codex.exe', ...tail],
    })
    expect(codexImageInvocation('/usr/local/bin/codex', tail, 'linux')).toEqual({
      argv: ['/usr/local/bin/codex', ...tail],
    })
    expect(codexImageInvocation('C:\\codex\\codex.BAT', tail, 'win32').argv.slice(1, 4))
      .toEqual(['/d', '/s', '/c'])
    expect(() => codexImageInvocation('C:\\bad%NAME%\\codex.cmd', tail, 'win32'))
      .toThrow(/unsafe Windows Codex launcher/)
    expect(() => codexImageInvocation('C:\\codex.cmd', [...tail, '&whoami'], 'win32'))
      .toThrow(/unsafe Windows Codex launcher/)
  })
  it('runs a real spaced Windows cmd shim and pipes its prompt without EINVAL', async () => {
    if (process.platform !== 'win32') return
    const root = await mkdtemp(join(tmpdir(), 'phoenix-image shim '))
    try {
      const shim = join(root, 'codex image.cmd')
      await writeFile(shim, '@echo off\r\nset /p INPUT=\r\necho result:%INPUT%\r\n')
      const process = spawnSubprocess({
        ...codexImageInvocation(shim, ['exec', '-'], 'win32'),
        cwd: root,
        signal: AbortSignal.timeout(8_000),
        graceMs: 1_000,
        stdio: { stdin: { data: 'raster-test\r\n' }, stdout: { maxBytes: 4_096 }, stderr: { maxBytes: 4_096 } },
      })
      const outcome = await process.done
      expect(outcome.exitCode, process.collected.stderr?.readFrom(0).text).toBe(0)
      expect(process.collected.stdout?.readFrom(0).text).toContain('result:raster-test')
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })
  it('selects npm or pnpm native Windows Codex instead of invoking a .cmd shim', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-codex-native-'))
    try {
      const shim = join(root, 'codex.cmd')
      const native = join(root, 'node_modules', '@openai', 'codex',
        'node_modules', '@openai', 'codex-win32-x64', 'vendor',
        'x86_64-pc-windows-msvc', 'bin', 'codex.exe')
      await mkdir(dirname(native), { recursive: true })
      if (process.platform === 'win32') await copyFile(process.execPath, native)
      else await writeFile(native, 'mock executable')
      const resolved = await resolveNativeCodexImageLauncher(shim, 'win32', 'x64')
      expect(resolved).toBe(native)
      const command = codexImageInvocation(resolved, ['exec', '-'], 'win32')
      expect(command).toEqual({ argv: [native, 'exec', '-'] })
      if (process.platform === 'win32') {
        const worker = spawnSubprocess({
          ...codexImageInvocation(resolved, ['--version'], 'win32'),
          cwd: root,
          signal: AbortSignal.timeout(8_000),
          graceMs: 1_000,
          stdio: { stdin: 'ignore', stdout: { maxBytes: 4_096 }, stderr: { maxBytes: 4_096 } },
        })
        expect((await worker.done).exitCode, worker.collected.stderr?.readFrom(0).text).toBe(0)
        expect(worker.collected.stdout?.readFrom(0).text.trim()).toBe(process.version)
      }
      expect(await resolveNativeCodexImageLauncher(shim, 'linux', 'x64')).toBe(shim)
      const pnpmShim = join(root, 'pnpm', 'codex.cmd')
      const pnpmNative = join(root, 'pnpm', 'global', '5', 'node_modules',
        '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64',
        'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe')
      await mkdir(dirname(pnpmNative), { recursive: true })
      await writeFile(pnpmNative, 'mock pnpm executable')
      expect(await resolveNativeCodexImageLauncher(pnpmShim, 'win32', 'x64')).toBe(pnpmNative)
      // Isolate the negative fixture from the native executable created above.
      // Discovery intentionally searches one parent directory for npm layouts.
      const unknownShim = join(root, 'empty', 'nested', 'unknown.cmd')
      await mkdir(dirname(unknownShim), { recursive: true })
      expect(await resolveNativeCodexImageLauncher(unknownShim, 'win32', 'x64'))
        .toBe(unknownShim)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('requires accurate medical stills instead of low-poly 3D output', () => {
    const prompt = clinicalRasterPrompt('Ilustración de neumotórax derecho con pleura, vasos y nervios intercostales')
    expect(prompt).toContain('IMAGEN FIJA RASTER')
    expect(prompt).toContain('HEMITORAX DERECHO')
    const left = clinicalRasterPrompt('Neumotórax izquierdo, pleura y nervios intercostales')
    expect(left).toContain('IMAGEN FIJA RASTER')
    expect(left).not.toContain('HEMITORAX DERECHO')
    const atlas = clinicalRasterPrompt('Ilustración de anatomía cardíaca normal')
    expect(atlas).toContain('IMAGEN FIJA RASTER')
    expect(atlas).not.toContain('NEUMOTORAX / AIRE PLEURAL')
    expect(prompt).toContain('surco costal')
    expect(prompt).toContain('No mostrar desviacion mediastinica')
    expect(prompt).toContain('no una escena 3D interactiva')
    expect(clinicalRasterPrompt('Photograph of a vintage bicycle')).toBe('Photograph of a vintage bicycle')
    expect(imageGenerationToolDescription).toContain('MEDICAL ANATOMY ROUTING')
    expect(imageGenerationToolDescription).toContain('CALL image_generation')
  })

  it('recognizes the current Codex doctor JSON shape with ChatGPT auth and image generation enabled', () => {
    expect(codexDoctorSupportsImageGeneration(JSON.stringify({
      checks: {
        'auth.storage': {
          details: [
            'stored auth mode: chatgpt',
            'stored API key: false',
            'stored ChatGPT tokens: true',
          ],
        },
        'config.load': {
          details: [
            'enabled feature flags: apps, image_generation, shell_tool',
          ],
        },
      },
    }))).toBe(true)
  })

  it('also accepts the legacy/compact enabled marker used by older doctor fixtures', () => {
    expect(codexDoctorSupportsImageGeneration(JSON.stringify({
      auth: { credentials: { 'stored ChatGPT tokens': true, 'stored auth mode': 'chatgpt' } },
      config: { load: { image_generation: 'enabled' } },
    }))).toBe(true)
  })

  it('refuses an API-key-only or image-disabled Codex posture', () => {
    expect(codexDoctorSupportsImageGeneration(JSON.stringify({
      auth: { credentials: { 'stored API key': true, 'stored ChatGPT tokens': false } },
      config: { load: { image_generation: 'enabled' } },
    }))).toBe(false)
    expect(codexDoctorSupportsImageGeneration(JSON.stringify({
      auth: { credentials: { 'stored ChatGPT tokens': true, 'stored auth mode': 'chatgpt' } },
      config: { load: { image_generation: 'disabled' } },
    }))).toBe(false)
    expect(codexDoctorSupportsImageGeneration(JSON.stringify({
      checks: {
        'auth.storage': { details: ['stored auth mode: chatgpt', 'stored ChatGPT tokens: true'] },
        'config.load': { details: ['enabled feature flags: apps, shell_tool'] },
      },
    }))).toBe(false)
  })

  it('classifies real worker failures without silently falling back to billed API usage', () => {
    expect(classifyCodexImageFailure('TooManyRequests: image_gen usage limit reached')).toBe('quota')
    expect(classifyCodexImageFailure('429 rate limit exceeded')).toBe('quota')
    expect(classifyCodexImageFailure('authentication required; sign in to ChatGPT')).toBe('auth')
    expect(classifyCodexImageFailure('image_generation is disabled in this build')).toBe('capability')
    expect(classifyCodexImageFailure('built-in image tool is not exposed')).toBe('capability')
    expect(classifyCodexImageFailure('codex: command failed')).toBe('runtime')
  })

  it('prefers Codex image credits independently of the active text model and keeps explicit backends strict', () => {
    expect(selectImageGenerationBackend(undefined, 'openai-codex')).toBe('codex')
    expect(selectImageGenerationBackend('auto', 'deepseek-official')).toBe('codex')
    expect(selectImageGenerationBackend('auto', 'openrouter')).toBe('codex')
    expect(imageGenerationBackendOrder('auto', 'deepseek-official')).toEqual(['codex', 'local', 'free'])
    expect(imageGenerationBackendOrder(undefined, 'phoenix-local')).toEqual(['codex', 'local', 'free'])
    expect(imageGenerationBackendOrder('local', 'openai-codex')).toEqual(['local'])
    expect(imageGenerationBackendOrder('free', 'openai-codex')).toEqual(['free'])
    expect(imageGenerationBackendOrder('codex', 'deepseek-official')).toEqual(['codex'])
    expect(freeImageProviderOrder).toEqual(['cloudflare', 'huggingface'])
  })

  it('routes opted-in likeness through real image input only, never text-only free engines', () => {
    expect(profileImageBackendOrder(undefined)).toEqual(['codex', 'local'])
    expect(profileImageBackendOrder('auto')).toEqual(['codex', 'local'])
    expect(profileImageBackendOrder('codex')).toEqual(['codex'])
    expect(profileImageBackendOrder('local')).toEqual(['local'])
    expect(() => profileImageBackendOrder('free')).toThrow('no admiten la fotografía real')
  })

  it('automatically invokes the installed native FastSD worker without an HTTP endpoint after Codex is unavailable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-native-fastsd-test-'))
    const previous = {
      CODEX_HOME: process.env.CODEX_HOME,
      PHOENIX_IMAGE_LOCAL_BASE_URL: process.env.PHOENIX_IMAGE_LOCAL_BASE_URL,
      PHOENIX_FASTSD_ENABLE: process.env.PHOENIX_FASTSD_ENABLE,
    }
    process.env.CODEX_HOME = root
    delete process.env.PHOENIX_IMAGE_LOCAL_BASE_URL
    delete process.env.PHOENIX_FASTSD_ENABLE
    const id = '0123456789abcdef0123456789abcdef'
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(64), Buffer.from([0xff, 0xd9])])
    const calls: string[] = []
    let invalid = false
    let policyRejected = false
    let tool: CapturedImageTool | undefined
    const saveImage = vi.fn(async () => ({
      attachmentId: 'fastsd-image', mediaType: 'image/jpeg', bytes: jpeg.length,
      width: 512, height: 512, name: 'fastsd.jpg',
    }))
    try {
      const context = {
        tools: { register(definition: CapturedImageTool) { tool = definition; return () => {} } },
        subprocess: {
          async resolveExecutable() { return 'codex' },
          spawn(spec: { argv: readonly string[]; cwd: string; env?: NodeJS.ProcessEnv; stdio: { stdin: { data: string } } }) {
            const local = spec.argv.includes('--generate-once')
            calls.push(local ? 'fastsd' : 'codex')
            const done = (async () => {
              if (!local) return { exitCode: 1 }
              expect(spec.env?.PHOENIX_LOCAL_IMAGE_HOME).toBe(spec.cwd)
              expect(JSON.parse(spec.stdio.stdin.data)).toEqual({ prompt: 'A forest at sunrise' })
              await writeFile(join(spec.cwd, id + '.jpg'), jpeg)
              return { exitCode: 0 }
            })()
            return { done, collected: {
              stdout: { readFrom: () => ({ text: local ? JSON.stringify({
                ok: true, model: 'rupeshs/flux2-klein-4b-int4-ov', markdown: invalid ? '![x](/private.jpg)' : '![Imagen generada localmente](/local-images/' + id + '.jpg)',
              }) : '' }) },
              stderr: { readFrom: () => ({ text: local ? '' : policyRejected ? 'content_policy_violation' : 'image_generation unavailable' }) },
            } }
          },
        },
        attachments: { saveImage, async readImage(ref: unknown) { return { ref, data: jpeg } } },
      } as unknown as Context
      installCodexImageGeneration(context)
      if (tool === undefined) throw new Error('Tool was not registered')
      const execution = { signal: new AbortController().signal, agent: {
        options: { provider: 'openai-codex' }, session: { header: { cwd: root } },
      } }
      const result = await tool.execute({ prompt: 'A forest at sunrise' }, execution)
      expect(calls).toEqual(['codex', 'fastsd'])
      expect(result).toMatchObject({ provider: 'local', model: 'rupeshs/flux2-klein-4b-int4-ov',
        attachment: { attachmentId: 'fastsd-image', width: 512, height: 512 } })
      expect(await readFile((result as { path: string }).path)).toEqual(jpeg)
      expect(saveImage).toHaveBeenCalledOnce()
      invalid = true
      await expect(tool.execute({ prompt: 'A forest at sunrise', backend: 'local' }, execution))
        .rejects.toThrow('invalid FastSD image receipt')
      expect(saveImage).toHaveBeenCalledOnce()
      process.env.PHOENIX_FASTSD_ENABLE = '0'
      await expect(tool.execute({ prompt: 'A forest at sunrise', backend: 'local' }, execution))
        .rejects.toThrow('native FastSD CPU is disabled')
      expect(calls).toEqual(['codex', 'fastsd', 'fastsd'])
      policyRejected = true
      delete process.env.PHOENIX_FASTSD_ENABLE
      await expect(tool.execute({ prompt: 'A forest at sunrise' }, execution))
        .rejects.toThrow('Codex rejected the request under its content policy')
      expect(calls).toEqual(['codex', 'fastsd', 'fastsd', 'codex'])
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) Reflect.deleteProperty(process.env, name)
        else process.env[name] = value
      }
      await rm(root, { recursive: true, force: true })
    }
  })

  it('passes the opted-in profile photo to a loopback image-to-image editor after Codex fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-profile-edit-'))
    const previousHome = process.env.CODEX_HOME
    const previousURL = process.env.PHOENIX_IMAGE_LOCAL_BASE_URL
    const previousModel = process.env.PHOENIX_IMAGE_LOCAL_MODEL
    process.env.CODEX_HOME = root
    process.env.PHOENIX_IMAGE_LOCAL_BASE_URL = 'http://127.0.0.1:9898/v1'
    process.env.PHOENIX_IMAGE_LOCAL_MODEL = 'image-edit-test'
    const source = Buffer.from([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80])
    const edited = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
    const reference = {
      attachmentId: 'sha256:real-profile',
      mediaType: 'image/webp',
      bytes: source.length,
      width: 768,
      height: 768,
      name: 'referencia-original-del-usuario.webp',
    }
    const calls: Array<{ path: string; body: FormData; redirect?: RequestRedirect }> = []
    let simulateRedirect = false
    let forwardedPrivatePhoto = false
    const codexLaunches: Array<{ argv: readonly string[]; cwd: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body
      if (!(body instanceof FormData)) throw new Error('Photo must be sent as multipart image data')
      const path = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      calls.push({ path, body, redirect: init?.redirect ?? 'follow' })
      // Model Node fetch following a malicious 307/308 from the local editor.
      // With redirect:error the multipart body must never reach that host.
      if (simulateRedirect) {
        if (init?.redirect === 'error') throw new TypeError('private photo redirect blocked')
        forwardedPrivatePhoto = true
      }
      return new Response(JSON.stringify({ data: [{ b64_json: edited.toString('base64') }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }))
    let tool: CapturedImageTool | undefined
    try {
      const context = {
        tools: {
          register(definition: CapturedImageTool) {
            tool = definition
            return () => {}
          },
        },
        subprocess: {
          async resolveExecutable() { return 'codex' },
          spawn({ argv, cwd }: { argv: readonly string[]; cwd: string }) {
            const isDoctor = argv.includes('doctor')
            if (!isDoctor) codexLaunches.push({ argv, cwd })
            return {
              done: Promise.resolve({ exitCode: isDoctor ? 0 : 1 }),
              collected: {
                stdout: { readFrom: () => ({ text: '' }) },
                stderr: { readFrom: () => ({ text: isDoctor ? '' : 'image_generation unavailable' }) },
              },
            }
          },
        },
        attachments: {
          async readImage(ref: { attachmentId: string }) {
            if (ref.attachmentId === reference.attachmentId) return { ref: reference, data: source }
            return { ref: { ...reference, attachmentId: 'sha256:edited', mediaType: 'image/png' }, data: edited }
          },
          async saveImage() {
            return {
              attachmentId: 'sha256:edited', mediaType: 'image/png',
              bytes: edited.length, width: 1024, height: 1024, name: 'edited.png',
            }
          },
        },
      } as unknown as Context
      installCodexImageGeneration(context)
      if (tool === undefined) throw new Error('Tool was not registered')
      const events = [
        { type: 'turn/start', data: {} },
        { type: 'user/message', data: {
          source: { kind: 'user' },
          content: [
            { type: 'image', attachment: reference },
            { type: 'text', text: 'Dame una imagen mía como comandante de nave, estilo del equipo Kira' },
          ],
        } },
      ]
      const execution = {
        signal: new AbortController().signal,
        agent: { options: { provider: 'openai-codex' }, session: { header: { cwd: root }, events } },
      }
      const result = await tool.execute({ prompt: 'Retrátame como comandante, estilo Kira' }, execution)
      expect(result).toMatchObject({ provider: 'local', model: 'image-edit-test' })
      expect(codexLaunches).toHaveLength(1)
      const imageIndex = codexLaunches[0]?.argv.indexOf('--image') ?? -1
      expect(imageIndex).toBeGreaterThan(0)
      expect(codexLaunches[0]?.argv[imageIndex + 1]).toBe('profile-original.webp')
      expect(codexLaunches[0]?.cwd).toContain('phoenix-user-photo-')
      expect(calls).toHaveLength(1)
      expect(calls[0]?.path).toBe('http://127.0.0.1:9898/v1/images/edits')
      expect(calls[0]?.redirect).toBe('error')
      expect(calls[0]?.body.get('model')).toBe('image-edit-test')
      expect(calls[0]?.body.get('prompt')).toEqual(expect.stringContaining('Kira team visual direction'))
      const sent = calls[0]?.body.get('image')
      expect(sent).toBeInstanceOf(Blob)
      expect(Buffer.from(await (sent as Blob).arrayBuffer())).toEqual(source)
      expect((result as { path: string }).path).toContain(join(root, '.artifacts', 'generated-images'))
      expect(await readFile((result as { path: string }).path)).toEqual(edited)

      // A local editor can redirect to a remote server; never replay the photo.
      simulateRedirect = true
      await expect(tool.execute({ prompt: 'Retrátame', backend: 'local' }, execution))
        .rejects.toThrow('private photo redirect blocked')
      expect(calls).toHaveLength(2)
      expect(calls[1]?.redirect).toBe('error')
      expect(forwardedPrivatePhoto).toBe(false)
      simulateRedirect = false

      // Reject remote image-to-image endpoints even if separately configured.
      process.env.PHOENIX_IMAGE_LOCAL_BASE_URL = 'https://remote.example.org/v1'
      await expect(tool.execute({ prompt: 'Retrátame', backend: 'local' }, execution))
        .rejects.toThrow('foto privada solo puede enviarse')
      expect(calls).toHaveLength(2)
      await expect(tool.execute({ prompt: 'Retrátame', backend: 'free' }, execution))
        .rejects.toThrow('no admiten la fotografía real')
      expect(calls).toHaveLength(2)
    } finally {
      vi.unstubAllGlobals()
      if (previousHome === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = previousHome
      if (previousURL === undefined) delete process.env.PHOENIX_IMAGE_LOCAL_BASE_URL
      else process.env.PHOENIX_IMAGE_LOCAL_BASE_URL = previousURL
      if (previousModel === undefined) delete process.env.PHOENIX_IMAGE_LOCAL_MODEL
      else process.env.PHOENIX_IMAGE_LOCAL_MODEL = previousModel
      await rm(root, { recursive: true, force: true })
    }
  })

  it('selects only a new or changed generated image and prefers the newest', () => {
    const baseline = new Map([
      ['/cache/old.png', '10:100'],
      ['/cache/changed.png', '20:100'],
    ])
    expect(selectFreshGeneratedImage(baseline, [
      { path: '/cache/old.png', mtimeMs: 10, bytes: 100 },
      { path: '/cache/changed.png', mtimeMs: 30, bytes: 120 },
      { path: '/cache/new.png', mtimeMs: 40, bytes: 90 },
    ])).toEqual({ path: '/cache/new.png', mtimeMs: 40, bytes: 90 })
  })

  it('tells the model to use the tool for explicit images and project visual deliverables', () => {
    expect(imageGenerationToolDescription).toContain('actual, high-quality raster image')
    expect(imageGenerationToolDescription).toContain('project')
    expect(imageGenerationToolDescription).toContain('logo')
    expect(imageGenerationToolDescription).toContain('webpage')
    expect(imageGenerationToolDescription).toContain('report')
    expect(imageGenerationToolDescription).toContain('type-appropriate')
    expect(imageGenerationToolDescription).toContain('hero')
    expect(imageGenerationToolDescription).toContain('charts')
    expect(imageGenerationToolDescription).toContain('OpenAI Codex')
    expect(imageGenerationToolDescription).toContain('backend=auto')
    expect(imageGenerationToolDescription).toContain('Higgsfield')
    expect(imageGenerationToolDescription).toContain('local image endpoint')
    expect(imageGenerationToolDescription).toContain('Cloudflare Workers AI')
    expect(imageGenerationToolDescription).toContain('Hugging Face free credits')
    expect(imageGenerationToolDescription).toContain('SVG, HTML, CSS, canvas')
    expect(imageGenerationToolDescription).toContain('brief or objective')
  })

  it('starts Codex without a serial doctor preflight and accepts a HARDNESS brief alias', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-image-generation-'))
    const previousHome = process.env.CODEX_HOME
    process.env.CODEX_HOME = root
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l0cAAAAASUVORK5CYII=',
      'base64',
    )
    let tool: CapturedImageTool | undefined
    let spawns = 0
    try {
      const context = {
        tools: {
          register(definition: CapturedImageTool) {
            tool = definition
            return () => {}
          },
        },
        subprocess: {
          async resolveExecutable() { return 'codex' },
          spawn() {
            spawns += 1
            const done = (async () => {
              const generated = join(root, 'generated_images')
              await mkdir(generated, { recursive: true })
              await writeFile(join(generated, 'fresh.png'), png)
              return { exitCode: 0 }
            })()
            return {
              done,
              collected: {
                stdout: { readFrom: () => ({ text: 'image generated' }) },
                stderr: { readFrom: () => ({ text: '' }) },
              },
            }
          },
        },
        attachments: {
          async saveImage() {
            return {
              attachmentId: 'image-1',
              mediaType: 'image/png',
              bytes: png.length,
              width: 1,
              height: 1,
              name: 'fresh.png',
            }
          },
          async readImage(ref: unknown) {
            return { ref, data: png }
          },
        },
      } as unknown as Context
      installCodexImageGeneration(context)
      if (tool === undefined) throw new Error('image_generation tool was not registered')

      expect(tool.timeoutMs).toBe(85 * 60_000)
      const result = await tool.execute(
        {
          objective: 'Generate the requested image',
          brief: 'A small test image',
          size: '1024x1024',
          quality: 'high',
        },
        {
          signal: new AbortController().signal,
          agent: { options: { provider: 'openai-codex' }, session: { header: { cwd: root } } },
        },
      )
      const exportedPath = join(root, '.artifacts', 'generated-images')
      expect(result).toMatchObject({
        provider: 'codex',
        attachment: { attachmentId: 'image-1' },
      })
      const actualPath = (result as { path: string }).path
      expect(actualPath).toContain(exportedPath)
      expect(await readFile(actualPath)).toEqual(png)
      await rm(join(root, 'generated_images', 'fresh.png'), { force: true })
      expect(await readFile(actualPath)).toEqual(png)
      expect(spawns).toBe(1)
    } finally {
      if (previousHome === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = previousHome
      await rm(root, { recursive: true, force: true })
    }
  })

  it('recovers an image written to the isolated Codex cwd and preserves the actual raster', async () => {
    const root = await mkdtemp(join(tmpdir(), 'phoenix-codex-cwd-test-'))
    const previousHome = process.env.CODEX_HOME
    process.env.CODEX_HOME = join(root, 'codex')
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l0cAAAAASUVORK5CYII=',
      'base64',
    )
    let tool: CapturedImageTool | undefined
    let workerDir = ''
    let workerArgs: readonly string[] = []
    let spawns = 0
    try {
      const context = {
        tools: {
          register(definition: CapturedImageTool) { tool = definition; return () => {} },
        },
        subprocess: {
          async resolveExecutable() { return 'codex' },
          spawn({ argv, cwd }: { argv: readonly string[]; cwd: string }) {
            spawns += 1
            workerDir = cwd
            workerArgs = argv
            const done = (async () => {
              const generated = join(cwd, 'generated_images')
              await mkdir(generated, { recursive: true })
              await writeFile(join(generated, 'new-image.png'), png)
              return { exitCode: 0 }
            })()
            return {
              done,
              collected: {
                stdout: { readFrom: () => ({ text: 'real image produced' }) },
                stderr: { readFrom: () => ({ text: '' }) },
              },
            }
          },
        },
        attachments: {
          async saveImage({ data }: { data: Uint8Array }) {
            expect(Buffer.from(data)).toEqual(png)
            return {
              attachmentId: 'sha256:new-codex-image', mediaType: 'image/png',
              bytes: png.length, width: 1, height: 1, name: 'new-image.png',
            }
          },
          async readImage(ref: unknown) { return { ref, data: png } },
        },
      } as unknown as Context
      installCodexImageGeneration(context)
      if (tool === undefined) throw new Error('image_generation tool was not registered')
      const result = await tool.execute({ prompt: 'A test image', backend: 'codex' }, {
        signal: new AbortController().signal,
        agent: { options: { provider: 'openai-codex' }, session: { header: { cwd: root } } },
      })
      expect(spawns).toBe(1)
      expect(workerDir).toContain('phoenix-codex-image-')
      expect(workerDir).not.toBe(root)
      expect(workerArgs.slice(workerArgs.indexOf('-s'), workerArgs.indexOf('-s') + 2))
        .toEqual(['-s', 'workspace-write'])
      expect(result).toMatchObject({
        provider: 'codex', attachment: { attachmentId: 'sha256:new-codex-image' },
      })
      const exported = (result as { path: string }).path
      expect(exported).toContain(join(root, '.artifacts', 'generated-images'))
      expect(await readFile(exported)).toEqual(png)
      await expect(readFile(join(workerDir, 'generated_images', 'new-image.png')))
        .rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      if (previousHome === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = previousHome
      await rm(root, { recursive: true, force: true })
    }
  })

  it('materializes an image from the durable attachment after its provider temp path disappears', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'phoenix-image-workspace-'))
    try {
      const data = Buffer.from([137, 80, 78, 71, 11, 22, 33])
      const attachment = {
        attachmentId: 'image-from-durable-store' as never,
        mediaType: 'image/png' as const,
        bytes: data.length,
        width: 1,
        height: 1,
      }
      const image = {
        provider: 'codex' as const,
        model: 'codex-integrated-image-generation',
        path: join(workspace, 'deleted-codex-temp.png'),
        attachment,
      }
      const store = {
        async readImage(ref: typeof attachment) {
          expect(ref.attachmentId).toBe(attachment.attachmentId)
          return { ref: attachment, data }
        },
      }
      const exported = await materializeGeneratedImageInWorkspace(store, image, workspace)
      expect(exported.path).toContain(join(workspace, '.artifacts', 'generated-images'))
      expect(exported.path).toMatch(/\.png$/u)
      expect(exported.attachment).toBe(attachment)
      expect(await readFile(exported.path)).toEqual(data)
      // Original Codex temp raster is absent; the exported asset survives.
      await expect(readFile(image.path)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(exported.path)).toEqual(data)
      expect(await materializeGeneratedImageInWorkspace(store as never, image, undefined)).toEqual(image)
    } finally {
      await rm(workspace, { force: true, recursive: true })
    }
  })

  it('refuses to export through a symlinked workspace asset folder', async () => {
    // Windows symlink creation is unavailable without Developer Mode on some CI hosts.
    if (process.platform === 'win32') return
    const workspace = await mkdtemp(join(tmpdir(), 'phoenix-image-stage-'))
    const other = await mkdtemp(join(tmpdir(), 'phoenix-image-other-'))
    try {
      await symlink(other, join(workspace, '.artifacts'), 'dir')
      const attachment = {
        attachmentId: 'image-one' as never,
        mediaType: 'image/png' as const,
        bytes: 4,
        width: 1,
        height: 1,
      }
      const image = {
        provider: 'codex' as const,
        model: 'test',
        path: 'unavailable.png',
        attachment,
      }
      let imageReads = 0
      const store = {
        async readImage() {
          imageReads += 1
          return { ref: attachment, data: Buffer.from([1, 2, 3, 4]) }
        },
      }
      await expect(materializeGeneratedImageInWorkspace(store, image, workspace))
        .rejects.toThrow('must not be a symlink')
      expect(imageReads).toBe(0)
    } finally {
      await rm(workspace, { force: true, recursive: true })
      await rm(other, { force: true, recursive: true })
    }
  })

  it('projects a generated image as a HARDNESS-compatible artifact', () => {
    let tool: CapturedImageTool | undefined
    const context = {
      tools: {
        register(definition: CapturedImageTool) {
          tool = definition
          return () => {}
        },
      },
      subprocess: {},
      attachments: {},
    } as unknown as Context
    installCodexImageGeneration(context)
    if (tool === undefined) throw new Error('image_generation tool was not registered')

    expect(tool.output.schema.properties.path).toMatchObject({ type: 'string' })
    expect(tool.output.schema.properties.provider).toMatchObject({
      enum: ['codex', 'local', 'cloudflare', 'huggingface'],
    })
    expect(tool.output.schema.required).toContain('path')
    expect(tool.output.presentationMeta?.({}, {
      provider: 'codex',
      model: 'codex-integrated-image-generation',
      path: 'C:/workspace/generated_images/portrait.png',
      attachment: {
        attachmentId: 'image-2',
        mediaType: 'image/png',
        bytes: 42,
        width: 1024,
        height: 1024,
        name: 'portrait.png',
      },
    })).toEqual({
      artifact: {
        id: 'image-2',
        mime: 'image/png',
        data: {
          provider: 'codex',
          model: 'codex-integrated-image-generation',
          path: 'C:/workspace/generated_images/portrait.png',
          attachment: {
            attachmentId: 'image-2',
            mediaType: 'image/png',
            bytes: 42,
            width: 1024,
            height: 1024,
            name: 'portrait.png',
          },
        },
      },
    })
  })
})

it('uses the actual host platform for native video registration and keeps unsupported hosts closed', () => {
  const registered = new Set<string>()
  const ctx = {
    tools: { register(tool: { name: string }) { registered.add(tool.name); return () => {} } },
    get: () => ({ hybridVideoAvailable: () => true, generateLocalH3: vi.fn() }),
  } as unknown as Context
  installCodexImageGeneration(ctx)
  expect(registered.has('local_video_generation')).toBe(process.platform === 'win32')
  expect(registered.has('local_video_status')).toBe(process.platform === 'win32')
  registered.clear()
  installCodexImageGeneration(ctx, 'linux')
  expect(registered.has('image_generation')).toBe(true)
  for (const name of ['local_video_generation', 'local_video_status', 'local_h3_visual_catalog', 'local_h3_reference_read']) {
    expect(registered.has(name)).toBe(false)
  }
})

it('resumes a MiniMax episode through the real registered video and status tools', async () => {
  const root = await mkdtemp(join(tmpdir(), 'h3-tool-episode-'))
  try {
    const registered = new Map<string, CapturedImageTool>()
    const box = (name: string, body: Buffer) => {
      const header = Buffer.alloc(8)
      header.writeUInt32BE(body.length + 8)
      header.write(name, 4)
      return Buffer.concat([header, body])
    }
    const handler = box('hdlr', Buffer.concat([Buffer.alloc(8), Buffer.from('vide')]))
    const mp4 = Buffer.concat([box('ftyp', Buffer.from('isom')), box('mdat', Buffer.alloc(4)),
      box('moov', box('trak', box('mdia', handler)))])
    const generate = vi.fn()
      .mockResolvedValueOnce({ completed: 1, total: 2 })
      .mockRejectedValueOnce(new Error('interrupción de prueba'))
      .mockResolvedValueOnce(mp4)
    const host = { localH3Configured: () => true, hybridVideoAvailable: () => true, generateLocalH3: generate }
    const ctx = {
      tools: { register: (tool: CapturedImageTool & { name: string }) => { registered.set(tool.name, tool) } },
      attachments: { saveFile: async () => ({ attachmentId: 'video-test' }) },
      get: (name: string) => name === 'pluginInventory' ? host : undefined,
    } as unknown as Context
    installCodexImageGeneration(ctx, 'win32')
    const render = registered.get('local_video_generation')!
    const status = registered.get('local_video_status')!
    const controller = new AbortController()
    const exec = { signal: controller.signal, agent: {
      options: { provider: 'phoenix-local' }, session: { header: { cwd: root } },
    } }
    const key = { seriesId: 'cuento', episode: 1 }
    const storyDraft = {
      entities:[{ id:'girl',kind:'character',name:'Niña' }],
      beats:[{ id:'departure',shot:1,storyTime:1,presentation:1 },{ id:'return',shot:2,storyTime:2,presentation:2 }],
      versions:[],facts:[],obligations:[],
    }
    expect(await status.execute(key, exec)).toMatchObject({ episodeStatus: { state: 'not_found' } })
    await expect(render.execute({
      ...key, storyDraft, cast: 'Una niña de abrigo violeta',
      imagePrompt: 'Una tarde en el campo', videoPrompt: 'Paseo bajo el sol',
      nativeAudio: { language: 'Spanish', voice: 'Adult', soundscape: 'Wind', music: 'N/A' },
      durationSeconds: 20, scenes: ['Sale de casa', 'Regresa'], dialogue: ['Hasta luego', 'Ya volví'],
    }, exec)).rejects.toThrow(/Tomas guardadas: 1/u)
    expect(await status.execute(key, exec)).toMatchObject({ episodeStatus: { state: 'pending', completed: 1, total: 2,
      storyContext:{ source:'planned-not-observed',story:storyDraft,status:'rendering' } } })
    const result = await render.execute({ ...key, resume: true }, exec) as { path: string }
    expect(generate).toHaveBeenNthCalledWith(3, expect.objectContaining({
      durationSeconds: 20, scenes: ['Sale de casa', 'Regresa'], dialogue: ['Hasta luego', 'Ya volví'],
    }), expect.any(AbortSignal))
    const renderSignal = generate.mock.calls[2]?.[1] as AbortSignal
    expect(renderSignal.aborted).toBe(false)
    expect(await render.execute({ ...key, resume: true }, exec)).toMatchObject({ path: result.path })
    expect(await status.execute(key, exec)).toMatchObject({ episodeStatus: { state: 'complete', completed: 2, path: result.path } })
    expect(generate).toHaveBeenCalledTimes(3)
    controller.abort('user-cancellation')
    expect(renderSignal.aborted).toBe(true)
    expect(renderSignal.reason).toBe('user-cancellation')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('exposes a bounded episode checkpoint and the exact native continuation in the video tool', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-video-lease-'))
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  try {
    const registered = new Map<string, CapturedImageTool>()
    const generate = vi.fn(async () => {
      now += 12 * 60_000
      return { completed: 1, total: 20 }
    })
    const ctx = {
      tools: { register: (tool: CapturedImageTool & { name: string }) => { registered.set(tool.name, tool) } },
      get: () => ({ localH3Configured: () => true, hybridVideoAvailable: () => true, generateLocalH3: generate }),
    } as unknown as Context
    installCodexImageGeneration(ctx, 'win32')
    const tool = registered.get('local_video_generation')!
    const args = { seriesId: 'cuento', episode: 1 }
    const result = await tool.execute({
      ...args, cast: 'Una exploradora de capa violeta',
      imagePrompt: 'Una exploradora al amanecer', videoPrompt: 'Cuaderno de viaje',
      durationSeconds: 300, scenes: Array.from({ length: 20 }, (_, i) => 'Camina por el pueblo, plano ' + i),
    }, { signal: new AbortController().signal, agent: {
      options: { provider: 'phoenix-local' }, session: { header: { cwd: root } },
    } })
    expect(tool.timeoutMs).toBe(120 * 60_000)
    expect(generate).toHaveBeenCalledTimes(1)
    expect(result).not.toHaveProperty('path')
    expect(result).toHaveProperty('progress', expect.stringContaining('Tomas listas 1/20.'))
    expect(result).toHaveProperty('progress', expect.stringContaining(
      'PHOENIX_H3_CONTINUATION ' + JSON.stringify({ resume: true, ...args }),
    ))
  } finally {
    clock.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
it.each(['lease', 'stall', 'cancel'] as const)('advances an unchanged standalone plan only while useful (%s)', async (mode) => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-standalone-lease-'))
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  try {
    const registered = new Map<string, CapturedImageTool>()
    const controller = new AbortController()
    let dispatch = 0
    const generate = vi.fn(async (_plan: unknown, signal: AbortSignal) => {
      // Registered tool composes caller cancellation with its own deadline.
      // Verify actual propagation rather than object identity across the wrapper.
      expect(signal.aborted).toBe(false)
      dispatch += 1
      if (mode === 'cancel' && dispatch === 2) {
        const reason=new Error('detenido')
        controller.abort(reason)
        expect(signal.aborted).toBe(true)
        expect(signal.reason).toBe(reason)
      }
      now += 4 * 60_000
      return { completed: mode === 'stall' ? 1 : dispatch, total: 20 }
    })
    const ctx = {
      tools: { register: (tool: CapturedImageTool & { name: string }) => { registered.set(tool.name, tool) } },
      get: () => ({ localH3Configured: () => true, hybridVideoAvailable: () => true, generateLocalH3: generate }),
    } as unknown as Context
    installCodexImageGeneration(ctx, 'win32')
    const tool = registered.get('local_video_generation')!
    const result = tool.execute({
      imagePrompt: 'Una exploradora al amanecer', videoPrompt: 'Cuaderno de viaje',
      durationSeconds: 300, scenes: Array.from({ length: 20 }, (_, i) => 'Camina por el pueblo, plano ' + i),
    }, { signal: controller.signal, agent: {
      options: { provider: 'phoenix-local' }, session: { header: { cwd: root } },
    } })
    if (mode === 'lease') {
      await expect(result).resolves.toHaveProperty('progress', expect.stringMatching(/Tomas listas 3\/20.*\bPHOENIX_H3_STANDALONE_CONTINUATION\b/isu))
      expect(generate).toHaveBeenCalledTimes(3)
    } else {
      await expect(result).rejects.toThrow(mode === 'cancel' ? 'detenido' : /progreso inv[aá]lido/u)
      expect(generate).toHaveBeenCalledTimes(2)
    }
    const firstPlan = generate.mock.calls[0]?.[0]
    expect(firstPlan).not.toHaveProperty('series')
    for (const [plan] of generate.mock.calls) expect(plan).toBe(firstPlan)
  } finally {
    clock.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
it('recovers the omitted multishot brief and exact nativeAudio alias without changing shots, words or retry identity', async () => {
  const generate = vi.fn(async (_plan: unknown) => { throw Error('plan captured') })
  const tool = nativeVideoToolForTest(generate)
  const scenes = [' [speaker: Ana] Ana points west. ', '[speaker: Juan] Juan turns east.']
  const dialogue = ['Mira allá.', 'Aquí voy.']
  const nativeAudio = { language: 'Spanish', voice: 'Dominican narrator', soundscape: 'Wind', music: 'N/A' }
  const plan = { imagePrompt: 'Ana and Juan, standing in the valley', durationSeconds: 12, scenes, dialogue }
  const exec = videoToolExecutionForTest()
  const raw = { ...plan, '/nativeAudio': nativeAudio }
  await expect(tool.execute(raw, exec)).rejects.toThrow('plan captured')
  await expect(tool.execute({ ...plan, nativeAudio }, exec)).rejects.toThrow('plan captured')
  const first = generate.mock.calls[0]?.[0]
  expect(first).toMatchObject({ videoPrompt: scenes[0]?.trim(), durationSeconds: 12, scenes, dialogue, nativeAudio })
  expect(first).not.toHaveProperty('/nativeAudio')
  expect(raw).not.toHaveProperty('nativeAudio')
  expect(first).toEqual(generate.mock.calls[1]?.[0])
})

it('derives a missing single-shot prompt from the exact authored scene without inventing content',async()=>{
  const generate=vi.fn(async (_plan:unknown)=>{throw Error('plan captured')})
  const tool=nativeVideoToolForTest(generate)
  await expect(tool.execute({ imagePrompt:'Ana in the valley',durationSeconds:5,scenes:['Ana camina.'] },videoToolExecutionForTest())).rejects.toThrow('plan captured')
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ videoPrompt:'Ana camina.',scenes:['Ana camina.'] })
})

it.each([
  ['both keys', { nativeAudio: { language: 'Spanish', voice: 'Narrator', soundscape: 'Wind', music: 'N/A' },
    '/nativeAudio': { language: 'Spanish', voice: 'Narrator', soundscape: 'Wind', music: 'N/A' } }, /nativeAudio/u],
  ['other alias', { '/audio': { language: 'Spanish' } }, /argumento/i],
  ['invalid alias value', { '/nativeAudio': { language: 'Esp' } }, /audio nativo/u],
  ['missing valid single-scene prompt', { scenes: ['  '] }, /guion|tomas/i],
  ['blank second scene', { scenes: ['Ana camina.', '  '] }, /tomas/i],
  ['overlong source', { scenes: ['x'.repeat(2501), 'Ana llega.'] }, /guion|tomas/i],
  ['malformed explicit prompt', { videoPrompt: ' ' }, /guion/i],
] as const)('does not guess or dispatch an invalid native video plan: %s', async (_name, fields, error) => {
  const generate = vi.fn(async (_plan: unknown) => ({ completed: 1, total: 2 }))
  const tool = nativeVideoToolForTest(generate)
  await expect(tool.execute({ imagePrompt: 'Ana in the valley', durationSeconds: 12,
    scenes: ['Ana walks west.', 'Ana turns east.'], ...fields }, videoToolExecutionForTest())).rejects.toThrow(error)
  expect(generate).not.toHaveBeenCalled()
})

it('replans an incomplete conversational short before dispatching its GPU job', async () => {
  const generate = vi.fn(async (_plan: unknown) => { throw Error('plan captured') })
  const tool = nativeVideoToolForTest(generate)
  const fields = {
    imagePrompt: 'Maya and Leo in a café', durationSeconds: 12,
    nativeAudio: { language: 'Spanish', voice: 'Dominican voices', soundscape: 'Café', music: 'N/A' },
    scenes: ['Maya [speaker: Maya] greets Leo. Leo listens.',
      'Same moment, now from a reverse over-the-shoulder angle: [speaker: Leo] answers.'],
  }
  await expect(tool.execute(fields, videoToolExecutionForTest())).rejects.toThrow(/frase literal.*corte/isu)
  expect(generate).not.toHaveBeenCalled()
  await expect(tool.execute({ ...fields, dialogue: ['Hola, Leo.', 'Qué gusto verte.'] },
    videoToolExecutionForTest())).rejects.toThrow(/corte/iu)
  expect(generate).not.toHaveBeenCalled()
  await expect(tool.execute({ ...fields, scenes: ['[cast: Maya, Leo] Maya [speaker: Maya] speaks. Leo listens.',
    '[cut] [cast: Leo] [anchor: Leo looks towards Maya with cup at chest.] [speaker: Leo] answers.'],
  dialogue: ['Hola, Leo.', 'Qué gusto verte.'] }, videoToolExecutionForTest())).rejects.toThrow('plan captured')
  await expect(tool.execute({ ...fields, scenes: ['Maya [speaker: Maya] greets Leo. Leo begins to answer as the shot ends.',
    '[speaker: Leo] answers.'], dialogue: ['Hola, Leo.', 'Qué gusto verte.'],
  speakerVoices: [{ speaker: 'Maya', voice: 'Woman' }, { speaker: 'Leo', voice: 'Man' }] },
  videoToolExecutionForTest())).rejects.toThrow(/otra voz/iu)
  expect(generate).toHaveBeenCalledTimes(1)
})
function nativeVideoToolForTest(generateLocalH3: (plan: unknown) => Promise<unknown>): CapturedImageTool {
  const registered = new Map<string, CapturedImageTool>()
  const ctx = {
    tools: { register: (tool: CapturedImageTool & { name: string }) => { registered.set(tool.name, tool) } },
    get: () => ({ hybridVideoAvailable: () => true, generateLocalH3 }),
  } as unknown as Context
  installCodexImageGeneration(ctx, 'win32')
  return registered.get('local_video_generation')!
}

function videoToolExecutionForTest(): Parameters<CapturedImageTool['execute']>[1] {
  return { signal: new AbortController().signal,
    agent: { options: { provider: 'phoenix-local' }, session: { header: { cwd: tmpdir() } } } }
}
describe('local series character image workflow', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/gqkAAAAASUVORK5CYII=', 'base64')
  const attach = {
    attachmentId: 'sha256:series-test-output' as StoredImageAttachment['ref']['attachmentId'],
    mediaType: 'image/png', bytes: png.length, width: 1, height: 1, name: 'qwen.png',
  } as const
  const save = { prompt: 'Anime portrait', seriesCharacter: { mode: 'save', seriesId: 'neon-city', name: 'Aika' } }
  const reuse = { prompt: 'Anime portrait at a neon station', seriesCharacter: { ...save.seriesCharacter, mode: 'reuse' } }

  function setup(workspace: string, available = true, preferFlux = false, fluxModel = 'FLUX.2 Klein 4B FP8') {
    let registered: CapturedImageTool | undefined
    const render = vi.fn(async (_input: { reference?: Blob; prompt: string }) => png)
    const renderFlux = vi.fn(async (_input: { reference?: Blob; secondaryReference?: Blob; prompt: string }) => png)
    const read = vi.fn(async (ref: { attachmentId: string }) => {
      if (ref.attachmentId === 'sha256:style-photo') return { ref: { ...attach,attachmentId:'sha256:style-photo',name:'style.png' }, data: Buffer.from('verified-style-bytes') }
      if (ref.attachmentId !== attach.attachmentId) throw new Error('Private image read is forbidden')
      return { ref: attach, data: png }
    })
    const ctx = {
      tools: { register(definition: CapturedImageTool & { name: string }) {
        if (definition.name === 'image_generation') registered = definition
        return () => {}
      } },
      subprocess: { async resolveExecutable() { throw new Error('Cloud must not be invoked') } },
      attachments: { readImage: read, async saveImage() { return attach } },
      get: () => available ? {
        generateQwenTrialImage: render, fluxImagePreferred: () => preferFlux,
        fluxGpuConfigured: () => preferFlux, fluxImageModel: () => fluxModel, generateFluxImage: renderFlux,
      } : undefined,
    } as unknown as Context
    installCodexImageGeneration(ctx)
    if (registered === undefined) throw new Error('Missing image tool')
    const invoke = (args: unknown, text: string, provider = 'phoenix-local', photo?: ImageAttachmentRef | ImageAttachmentRef[]) =>
      registered?.execute(args, {
        signal: new AbortController().signal,
        agent: { options: { provider }, session: { header: { cwd: workspace }, events: [
          { type: 'turn/start', data: {} },
          { type: 'user/message', data: { source: { kind: 'user' }, content: [
            { type: 'text', text }, ...(photo === undefined ? [] : (Array.isArray(photo)?photo:[photo]).map(attachment=>({ type:'image',attachment }))),
          ] } },
        ] } },
      })
    return { render, renderFlux, read, invoke }
  }

  it('saves the trusted Qwen PNG and forwards the exact reference in a fresh session', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'phoenix-series-image-e2e-'))
    try {
      const create = setup(workspace)
      const first = await create.invoke(save, 'Genera una imagen y guarda el personaje Aika de la serie neon-city.')
      expect(first).toMatchObject({ provider: 'local', seriesCharacter: { name: 'Aika', seriesId: 'neon-city', mode: 'save' } })
      expect(create.render.mock.calls[0]?.[0].reference).toBeUndefined()
      const next = setup(workspace)
      const second = await next.invoke(reuse, 'Reutiliza el personaje AIKA de la serie neon-city en la estación.')
      expect(second).toMatchObject({ provider: 'local', seriesCharacter: { name: 'Aika', seriesId: 'neon-city', mode: 'reuse' } })
      expect((second as { seriesCharacter: { id: string } }).seriesCharacter.id)
        .toBe((first as { seriesCharacter: { id: string } }).seriesCharacter.id)
      const forwarded = next.render.mock.calls[0]?.[0].reference
      expect(forwarded?.type).toBe('image/png')
      expect(Buffer.from(await forwarded!.arrayBuffer())).toEqual(png)
      expect(next.render.mock.calls[0]?.[0].prompt).toContain('same character identity')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })


  it('stages visual sheets and approves exact bytes without GPU; cross-series reuse never approves a new variation', async () => {
    const workspace=await mkdtemp(join(tmpdir(),'phoenix-visual-sheet-e2e-'))
    try{
      const mock=setup(workspace)
      const key={ seriesId:'neon-city',kind:'character',name:'Aika',version:'v1' }
      const first=await mock.invoke({ prompt:'Aika character sheet',seriesVisualAsset:{ ...key,mode:'draft' } },
        'Genera la ficha del personaje Aika versión v1 de neon-city.')
      expect(first).toMatchObject({ seriesVisualAsset:{ ...key,status:'draft' } })
      const sha=(first as { seriesVisualAsset:{ sha256:string } }).seriesVisualAsset.sha256
      const repeat={ prompt:'New framing',seriesVisualAsset:{ ...key,mode:'reuse' } }
      await expect(mock.invoke(repeat,'Reutiliza Aika v1 de neon-city.')).rejects.toThrow(/aprobada/)
      expect(mock.render).toHaveBeenCalledTimes(1)
      const approve={ prompt:'Approve exact sheet',seriesVisualAsset:{ ...key,mode:'approve',candidateSha:sha } }
      await expect(mock.invoke(approve,'No apruebes Aika v1 de neon-city.')).rejects.toThrow()
      const accepted=await mock.invoke(approve,'Aprueba Aika v1 de neon-city.')
      expect(accepted).toMatchObject({ seriesVisualAsset:{ sha256:sha,status:'approved' } })
      expect(mock.render).toHaveBeenCalledTimes(1)
      const cross={ prompt:'Aika at the lighthouse',seriesVisualAsset:{ ...key,seriesId:'new-world',
        sourceSeriesId:'neon-city',mode:'reuse' } }
      await expect(mock.invoke(cross,'Reutiliza Aika v1 de new-world.')).rejects.toThrow()
      const output=await mock.invoke(cross,'Reutiliza Aika v1 de neon-city en new-world.')
      expect(output).toMatchObject({ referenceSupplied:true,seriesVisualAsset:{
        seriesId:'neon-city',targetSeriesId:'new-world',status:'reference-reused',sha256:sha } })
      expect(Buffer.from(await mock.render.mock.calls[1]![0].reference!.arrayBuffer())).toEqual(png)
      expect(mock.render).toHaveBeenCalledTimes(2)
      const variant=await mock.invoke({ prompt:'Aika in coat',seriesVisualAsset:{ ...key,version:'v2',sourceVersion:'v1',mode:'draft' } },
        'Genera Aika v2 de neon-city usando v1.')
      expect(variant).toMatchObject({ seriesVisualAsset:{ version:'v2',status:'draft' } })
      expect(Buffer.from(await mock.render.mock.calls[2]![0].reference!.arrayBuffer())).toEqual(png)
      const sideImage=Buffer.from(png)
      sideImage.writeUInt8(sideImage.readUInt8(42)^1,42)
      mock.render.mockResolvedValueOnce(sideImage)
      const profile=await mock.invoke({ prompt:'Aika profile',seriesVisualAsset:{ ...key,version:'v1-profile-left',sourceVersion:'v1',mode:'draft',viewRole:'profile-left' } },
        'Genera Aika v1-profile-left de neon-city usando v1.')
      expect(profile).toMatchObject({ referenceSupplied:true,seriesVisualAsset:{ viewRole:'profile-left',baseVersion:'v1',status:'draft' } })
      expect(Buffer.from(await mock.render.mock.calls[3]![0].reference!.arrayBuffer())).toEqual(png)
      expect(mock.render.mock.calls[3]![0].prompt).toMatch(/left profile/i)
    }finally{await rm(workspace,{ recursive:true,force:true })}
  })

  it('honors the explicit owner FLUX primary path for ordinary images and saved character references, without fallback',async()=>{
    const workspace=await mkdtemp(join(tmpdir(),'phoenix-flux-primary-'))
    try{
      const mock=setup(workspace,true,true)
      const result=await mock.invoke({ prompt:'Anime portrait',backend:'qwen-image' },'Crea un retrato anime.')
      expect(result).toMatchObject({ provider:'local',model:'FLUX.2 Klein 4B FP8' })
      await mock.invoke(save,'Guarda el personaje Aika de la serie neon-city.')
      await mock.invoke(reuse,'Usa el personaje Aika de la serie neon-city.')
      expect(mock.render).not.toHaveBeenCalled()
      expect(mock.renderFlux).toHaveBeenCalledTimes(3)
      expect(Buffer.from(await mock.renderFlux.mock.calls[2]![0].reference!.arrayBuffer())).toEqual(png)
      mock.renderFlux.mockRejectedValueOnce(Error('FLUX failed'))
      await expect(mock.invoke({ prompt:'Anime portrait' },'Crea un retrato anime.')).rejects.toThrow('FLUX failed')
      expect(mock.render).not.toHaveBeenCalled()
      await mock.invoke({ prompt:'Anime portrait' },'Crea un retrato anime con Qwen-Image.')
      expect(mock.render).toHaveBeenCalledTimes(1)
    }finally{await rm(workspace,{ recursive:true,force:true })}
  })
  it('binds the real photo and style image in the current turn for FLUX3 instead of generating from text',async()=>{
    const workspace=await mkdtemp(join(tmpdir(),'phoenix-flux-real-photo-'))
    try{
      const mock=setup(workspace,true,true,'FLUX.3 Image Klein 5.6B INT8')
      const photo={ ...attach,name:'abril-real.jpg' } as ImageAttachmentRef
      const style={ ...attach,attachmentId:'sha256:style-photo' as ImageAttachmentRef['attachmentId'],name:'manango-style.png' } as ImageAttachmentRef
      const result=await mock.invoke({ prompt:'Original character with first photo and second style image' },
        'Crea una imagen de Abril usando como referencia principal su foto real adjunta y el estilo de dibujo de Mañango como referencia artística.', 'phoenix-local', [photo,style])
      expect(mock.renderFlux.mock.calls[0]?.[0].reference).toBeInstanceOf(Blob)
      expect(mock.renderFlux.mock.calls[0]?.[0].secondaryReference).toBeInstanceOf(Blob)
      expect(Buffer.from(await mock.renderFlux.mock.calls[0]![0].reference!.arrayBuffer())).toEqual(png)
      expect(Buffer.from(await mock.renderFlux.mock.calls[0]![0].secondaryReference!.arrayBuffer())).toEqual(Buffer.from('verified-style-bytes'))
      expect(result).toMatchObject({ provider:'local',referenceSupplied:true,model:'FLUX.3 Image Klein 5.6B INT8' })
      expect(mock.render).not.toHaveBeenCalled()
    }finally{await rm(workspace,{ recursive:true,force:true })}
  })
  it('rejects a model-declared unnecessary placeholder during a video request before occupying the GPU',async()=>{
    const workspace=await mkdtemp(join(tmpdir(),'phoenix-image-noop-'))
    try{
      const mock=setup(workspace,true,true)
      await expect(mock.invoke({ prompt:'Placeholder check - not needed' },'Crea ahora el corto anime de Abril y Mañango de 30 segundos.')).rejects.toThrow(/local_video_generation|innecesaria/)
      expect(mock.renderFlux).not.toHaveBeenCalled()
      expect(mock.render).not.toHaveBeenCalled()
    }finally{await rm(workspace,{ recursive:true,force:true })}
  })
  it('binds both explicitly requested plural visual references to a scene image during video preparation',async()=>{
    const workspace=await mkdtemp(join(tmpdir(),'phoenix-plural-image-source-'))
    try{
      const mock=setup(workspace,true,true,'FLUX.3 Image Klein 5.6B INT8')
      const actor={ ...attach,name:'abril.png' } as ImageAttachmentRef
      const cat={ ...attach,attachmentId:'sha256:style-photo' as ImageAttachmentRef['attachmentId'],name:'manango.png' } as ImageAttachmentRef
      await mock.invoke({ prompt:'Opening scene: two actors in a living room' },
        'Crea ahora el corto anime. Usa las dos referencias visuales adjuntas exactamente para preservar ambas identidades en las tomas.',
        'phoenix-local',[actor,cat])
      expect(mock.renderFlux.mock.calls[0]?.[0].reference).toBeInstanceOf(Blob)
      expect(mock.renderFlux.mock.calls[0]?.[0].secondaryReference).toBeInstanceOf(Blob)
    }finally{await rm(workspace,{ recursive:true,force:true })}
  })
  it('honors explicit plural reference non-use and legitimate visual placeholder requests',async()=>{
    const workspace=await mkdtemp(join(tmpdir(),'phoenix-image-source-optout-'))
    try{
      const mock=setup(workspace,true,true)
      const actor={ ...attach,name:'abril.png' } as ImageAttachmentRef
      const cat={ ...attach,attachmentId:'sha256:style-photo' as ImageAttachmentRef['attachmentId'],name:'manango.png' } as ImageAttachmentRef
      await mock.invoke({ prompt:'A simple neutral placeholder card with an empty frame' },
        'Crea una imagen de marcador de posición. No uses las dos referencias visuales adjuntas.', 'phoenix-local',[actor,cat])
      expect(mock.read.mock.calls.every(([ref])=>ref.attachmentId===attach.attachmentId)).toBe(true)
      expect(mock.read).toHaveBeenCalledTimes(1) // materialize generated output, not either input
      expect(mock.renderFlux.mock.calls[0]?.[0].reference).toBeUndefined()
      expect(mock.renderFlux.mock.calls[0]?.[0].secondaryReference).toBeUndefined()
    }finally{await rm(workspace,{ recursive:true,force:true })}
  })
  it('reports a successful reference input without exposing the source path', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'phoenix-qwen-source-receipt-'))
    try {
      const mock = setup(workspace)
      const result = await mock.invoke({ prompt: 'Ken, four-angle model sheet', backend: 'qwen-image' },
        'Crea a Ken como la imagen de frente, perfil y espalda.', 'phoenix-local', attach as ImageAttachmentRef)
      expect(result).toMatchObject({ provider: 'local', referenceSupplied: true })
      expect(Object.keys(result as object)).not.toContain('sourcePath')
      expect(Object.keys(result as object)).not.toContain('sourceAttachment')
      expect(mock.render.mock.calls[0]?.[0].prompt).toContain('same character identity')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })
  it('does not dispatch when the model invents intent, chooses cloud, or supplies a photo', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'phoenix-series-image-deny-'))
    const remote = vi.fn(async () => { throw new Error('Remote image call is forbidden') })
    vi.stubGlobal('fetch', remote)
    try {
      const mock = setup(workspace)
      const prompt = 'Guarda el personaje Aika de la serie neon-city.'
      await expect(mock.invoke(save, 'Genera cualquier imagen.')).rejects.toThrow(/mensaje|personaje/i)
      await expect(mock.invoke(save, 'No guardes el personaje Aika de la serie neon-city.')).rejects.toThrow(/mensaje|personaje/i)
      await expect(mock.invoke({ ...save, backend: 'free' }, prompt)).rejects.toThrow(/Qwen.*local/i)
      await expect(mock.invoke(save, prompt, 'codex')).rejects.toThrow(/local/i)
      await expect(mock.invoke(save, prompt, 'phoenix-local', { ...attach, attachmentId: 'sha256:private-photo' as StoredImageAttachment['ref']['attachmentId'] }))
        .rejects.toThrow(/foto|imagen/i)
      await expect(mock.invoke(save, prompt + ' Usa mi foto como referencia.')).rejects.toThrow(/foto|imagen/i)
      await expect(mock.invoke(reuse, 'Usa el personaje Aika de la serie neon-city.')).rejects.toThrow(/referencia/i)
      await expect(setup(workspace, false).invoke(save, prompt)).rejects.toThrow(/Qwen.*disponible/i)
      expect(mock.render).not.toHaveBeenCalled()
      expect(mock.read).not.toHaveBeenCalled()
      expect(remote).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      await rm(workspace, { recursive: true, force: true })
    }
  })
})

it('publishes owned reference previews, then completes a short standalone video in one immutable tool invocation', async () => {
  const root=await mkdtemp(join(tmpdir(),'phoenix-standalone-preview-'))
  try {
    const box=(name:string,body:Buffer)=>{
      const header=Buffer.alloc(8);header.writeUInt32BE(body.length+8);header.write(name,4)
      return Buffer.concat([header,body])
    }
    const handler=box('hdlr',Buffer.concat([Buffer.alloc(8),Buffer.from('vide')]))
    const mp4=Buffer.concat([box('ftyp',Buffer.from('isom')),box('mdat',Buffer.alloc(4)),
      box('moov',box('trak',box('mdia',handler)))])
    const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(24)])
    const startedAt=Date.now()-5000
    const events:{ type:string;data:unknown;time?:number }[]=[{ type:'turn/start',data:{ turn:1 },time:startedAt },
      { type:'tool/call',data:{ callId:'owned',turn:1 } }]
    const append=vi.fn((type:string,data:unknown)=>{events.push({ type,data })})
    const registered=new Map<string,CapturedImageTool>()
    const saveImage=vi.fn(async()=>({ attachmentId:'reference',mediaType:'image/png' }))
    const saveFile=vi.fn(async()=>({ attachmentId:'clip',mediaType:'video/mp4' }))
    const generate=vi.fn(async(_plan:unknown,_signal:AbortSignal,publish?:(item:unknown)=>Promise<void>)=>{
      await publish?.({ revision:'a'.repeat(64),sha:createHash('sha256').update(png).digest('hex'),
        kind:'reference',ordinal:0,total:2,data:png })
      const shot={ revision:'a'.repeat(64),sha:createHash('sha256').update(mp4).digest('hex'),ordinal:1,total:2,data:mp4 }
      await publish?.({ ...shot,kind:'candidate' })
      await publish?.({ ...shot,kind:'accepted' })
      if(generate.mock.calls.length===1){
        const data=Buffer.alloc(0)
        await publish?.({ ...shot,kind:'progress',data,sha:createHash('sha256').update(data).digest('hex'),
          progress:{ phase:'rendering',startedAt:Date.now()-500,phaseAt:Date.now(),
            estimate:{ activeSeconds:65,renderSeconds:124,samples:3 } } })
        return { completed:1,total:2 }
      }
      return mp4
    })
    const ctx={
      tools:{ register:(tool:CapturedImageTool & { name:string })=>{registered.set(tool.name,tool)} },
      attachments:{ saveImage,saveFile },
      get:()=>({ hybridVideoAvailable:()=>true,generateLocalH3:generate }),
    } as unknown as Context
    installCodexImageGeneration(ctx, 'win32')
    const tool=registered.get('local_video_generation')
    if(!tool)throw Error('Video tool unavailable')
    const exec={ callId:'owned',signal:new AbortController().signal,agent:{
      options:{ provider:'phoenix-local' },session:{ header:{ cwd:root },events,append },
    } }
    const result=await tool.execute({ imagePrompt:'A railway at dusk',videoPrompt:'Observe the train',
      durationSeconds:12,scenes:['Look west','Look east'] },exec)
    expect(result).not.toHaveProperty('progress')
    expect(result).toHaveProperty('path')
    expect(generate).toHaveBeenCalledTimes(2)
    expect(generate.mock.calls[0]?.[0]).toBe(generate.mock.calls[1]?.[0])
    expect(append).toHaveBeenCalledTimes(4)
    expect(events[3]?.data).toMatchObject({ kind:'candidate',content:{ type:'file' } })
    expect(events[4]?.data).toMatchObject({ kind:'accepted' })
    expect(events[4]?.data).not.toHaveProperty('content')
    expect(events[5]?.data).toMatchObject({ kind:'progress',progress:{ startedAt,scope:'turn',
      estimate:{ activeSeconds:65,renderSeconds:124,samples:3 } } })
    expect(append).toHaveBeenCalledWith('tool/media-preview',expect.objectContaining({ callId:'owned',kind:'reference',
      content:{ type:'image',attachment:{ attachmentId:'reference',mediaType:'image/png' } } }))
    expect(saveImage).toHaveBeenCalledOnce()
    expect(saveFile).toHaveBeenCalledTimes(2)
  } finally {await rm(root,{ recursive:true,force:true })}
})

it('exposes the pre-render production plan in the native tool guidance', () => {
  const descriptions=new Map<string,string>()
  const ctx={
    tools:{ register(tool:{ name:string;description:string }){descriptions.set(tool.name,tool.description);return()=>{}} },
    subprocess:{},attachments:{},get:()=>undefined,
  } as unknown as Context
  installCodexImageGeneration(ctx, 'win32')
  const description=descriptions.get('local_video_generation')
  expect(description).toContain('ANTES DE LA PRIMERA GENERACIÓN')
  expect(description).toContain('reserva los eventos futuros')
  expect(description).toContain('Corrige contradicciones antes de llamar')
})

it('does not dispatch a different local video plan after a real terminal QA result in the request', async () => {
  const generateLocalH3=vi.fn(async()=>{throw Error('reached Host')})
  const registered=new Map<string,CapturedImageTool>()
  installCodexImageGeneration({
    tools:{ register:(tool:CapturedImageTool & { name:string })=>{registered.set(tool.name,tool)} },
    attachments:{},get:()=>({ hybridVideoAvailable:()=>true,generateLocalH3 }),
  } as unknown as Context, 'win32')
  const tool=registered.get('local_video_generation')
  if(!tool)throw Error('Video tool unavailable')
  const user={ type:'user/message',data:{ source:{ kind:'user' } } }
  const call=(callId:string)=>({ type:'tool/call',data:{ callId,name:'local_video_generation' } })
  const events=[user,call('first'),{ type:'tool/result',data:{
    message:{ source:{ kind:'tool',callId:'first' } },error:{ code:'PHOENIX_H3_QA_TERMINAL' },
  } },call('changed')]
  const ctx=(callId:string)=>({ callId,signal:new AbortController().signal,agent:{
    options:{ provider:'phoenix-local' },session:{ header:{ cwd:tmpdir() },events },
  } })
  const changed={ imagePrompt:'A different railway',videoPrompt:'A different scene',durationSeconds:5 }
  await expect(tool.execute(changed,ctx('changed'))).rejects.toThrow(/No se inició otro video/u)
  expect(generateLocalH3).not.toHaveBeenCalled()
  events.push(user,call('next'))
  await expect(tool.execute(changed,ctx('next'))).rejects.toThrow('reached Host')
  expect(generateLocalH3).toHaveBeenCalledOnce()
})

it('dispatches the historical standalone plan rather than replacement arguments on a human resume', async () => {
  const generateLocalH3=vi.fn(async(_plan:unknown)=>{throw Error('Host reached')})
  const registered=new Map<string,CapturedImageTool>()
  installCodexImageGeneration({
    tools:{ register:(tool:CapturedImageTool & { name:string })=>{registered.set(tool.name,tool)} },
    attachments:{},get:()=>({ hybridVideoAvailable:()=>true,generateLocalH3 }),
  } as unknown as Context, 'win32')
  const tool=registered.get('local_video_generation')
  if(!tool)throw Error('Video tool unavailable')
  const human=(text:string)=>({ type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'text',text }] } })
  const call=(callId:string,args:unknown)=>({ type:'tool/call',data:{
    callId,name:'local_video_generation',arguments:JSON.stringify(args),
  } })
  const plan={ imagePrompt:'A railway at dawn',durationSeconds:12,scenes:['Look west','Look east'] }
  const retry={ ...plan,scenes:['Look west','Leave the railway'] }
  const events=[human('Haz el corto'),call('first',plan),{ type:'tool/media-preview',data:{
    callId:'first',kind:'reference',previewId:'a'.repeat(64)+':reference:0:'+'b'.repeat(64),
  } },human('Continúa el mismo corto, reutiliza la referencia que ya preparaste y aprobaste'),call('resumed',retry)]
  const exec={ callId:'resumed', signal:new AbortController().signal, agent:{
    options:{ provider:'phoenix-local' },session:{ header:{ cwd:tmpdir() },events },
  } }
  await expect(tool.execute(retry,exec)).rejects.toThrow('Host reached')
  expect(generateLocalH3).toHaveBeenCalledOnce()
  expect(generateLocalH3.mock.calls[0]?.[0]).toMatchObject({ ...plan, videoPrompt:plan.scenes[0] })
})

it('dispatches a standalone editorial repair using the original authorized plan and only the specified cut', async()=>{
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host repair reached')})
  const tool=nativeVideoToolForTest(generate)
  const human=(text:string)=>({ type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'text',text }] } })
  const call=(callId:string,args:unknown)=>({ type:'tool/call',data:{ callId,name:'local_video_generation',arguments:JSON.stringify(args) } })
  const plan={ imagePrompt:'Railway at dusk',durationSeconds:12,scenes:['Aitana waits','Aitana turns'] }
  const repair={ standaloneRepair:{ ordinal:2,direction:'Keep the prior camera axis.',replacementScene:'Aitana waits, facing west in a fixed medium shot.' } }
  const events=[human('Haz el corto'),call('original',plan),{ type:'tool/media-preview',data:{
    callId:'original',kind:'reference',previewId:'a'.repeat(64)+':reference:0:'+'b'.repeat(64) } },
  human('Corrige el segundo corte; conserva el primero'),call('repair',repair)]
  const exec={ callId:'repair',signal:new AbortController().signal,agent:{ options:{ provider:'phoenix-local' },
    session:{ header:{ cwd:tmpdir() },events } } }
  await expect(tool.execute({ ...repair,imagePrompt:'wrong new plan' },exec)).rejects.toThrow('Revisión inválida')
  expect(generate).not.toHaveBeenCalled()
  await expect(tool.execute(repair,exec)).rejects.toThrow('Host repair reached')
  expect(generate).toHaveBeenCalledOnce()
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ ...plan,videoPrompt:plan.scenes[0],standaloneRepair:repair.standaloneRepair })
})
it('does not dispatch a fresh whole plan when the user explicitly preserved the first shot', async()=>{
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host repair reached')})
  const tool=nativeVideoToolForTest(generate)
  const human=(text:string)=>({ type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'text',text }] } })
  const call=(callId:string,args:unknown)=>({ type:'tool/call',data:{ callId,name:'local_video_generation',arguments:JSON.stringify(args) } })
  const plan={ imagePrompt:'Railway at dusk',durationSeconds:12,scenes:['Aitana waits','[cut] Aitana turns'] }
  const changed={ ...plan,scenes:['Aitana waits with her hands down','[cut] Aitana turns without changing her coat'] }
  const request='Ahora deja el corto con la primera toma intacta y solo la segunda bien empalmada, sin cambiar la ropa.'
  const events=[human('Haz el corto'),call('original',plan),{ type:'tool/media-preview',data:{
    callId:'original',kind:'reference',previewId:'a'.repeat(64)+':reference:0:'+'b'.repeat(64) } },
  human(request),call('repair',changed)]
  const exec={ callId:'repair',signal:new AbortController().signal,agent:{ options:{ provider:'phoenix-local' },
    session:{ header:{ cwd:tmpdir() },events } } }
  await expect(tool.execute(changed,exec)).rejects.toThrow('Host repair reached')
  expect(generate).toHaveBeenCalledOnce()
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ ...plan,standaloneRepair:{ ordinal:2,direction:request } })
})

it('dispatches one autonomous final cut repair after terminal QA without a new human message',async()=>{
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host repair reached')})
  const tool=nativeVideoToolForTest(generate)
  const plan={ imagePrompt:'Railway',durationSeconds:12,scenes:['A woman waits','A man answers'] }
  const repair={ standaloneRepair:{ ordinal:2,direction:'Correct only the final shot',replacementScene:'A man alone looks left.' } }
  const call=(callId:string,args:unknown)=>({ type:'tool/call',data:{ callId,name:'local_video_generation',arguments:JSON.stringify(args) } })
  const preview=(kind:string,ordinal:number)=>({ type:'tool/media-preview',data:{ callId:'original',kind,ordinal,
    previewId:'a'.repeat(64)+':'+kind+':'+ordinal+':'+'b'.repeat(64) } })
  const events=[{ type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'text',text:'Hazme un video' }] } },
    call('original',plan),preview('accepted',1),preview('rejected',2),{ type:'tool/result',data:{
      message:{ source:{ kind:'tool',callId:'original' } },error:{ code:'PHOENIX_H3_QA_TERMINAL' } } },call('repair',repair)]
  const exec={ callId:'repair',signal:new AbortController().signal,agent:{ options:{ provider:'phoenix-local' },
    session:{ header:{ cwd:tmpdir() },events } } }
  await expect(tool.execute(repair,exec)).rejects.toThrow('Host repair reached')
  expect(generate).toHaveBeenCalledOnce()
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ ...plan,standaloneRepair:repair.standaloneRepair })
})

it('routes four native 15-second Original shots to Host admission without silently repartitioning them',async()=>{
  const registered=new Map<string,CapturedImageTool>()
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host native qualification check')})
  const ctx={
    tools:{ register:(tool:CapturedImageTool&{ name:string })=>{registered.set(tool.name,tool)} },
    get:()=>({ hybridVideoAvailable:()=>true,videoModelProfile:()=> 'original-anyflow4',generateLocalH3:generate }),
  } as unknown as Context
  installCodexImageGeneration(ctx, 'win32')
  const tool=registered.get('local_video_generation')!
  const scenes=[
    '[cast: Ana] Ana waits beside a window.',
    '[cut] [cast: Ana] [anchor: Ana faces the window.] Ana waves.',
    '[cut] [cast: Ana] [anchor: Ana holds the handle.] Ana opens the window.',
    '[cut] [cast: Ana] [anchor: Ana watches the street.] Ana smiles.',
  ]
  const raw={ imagePrompt:'Ana waits beside a window.',durationSeconds:60,scenes,dialogue:['','','',''],
    nativeAudio:{ language:'Spanish',voice:'none',soundscape:'Wind',music:'N/A' } }
  await expect(tool.execute(raw,videoToolExecutionForTest())).rejects.toThrow('Host native qualification check')
  expect(generate).toHaveBeenCalledTimes(1)
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ durationSeconds:60,scenes,dialogue:raw.dialogue })
})

it('routes a 12-second native Original standalone shot to Host admission without silently splitting it',async()=>{
  const registered=new Map<string,CapturedImageTool>()
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host native qualification check')})
  const ctx={
    tools:{ register:(tool:CapturedImageTool&{ name:string })=>{registered.set(tool.name,tool)} },
    get:()=>({ hybridVideoAvailable:()=>true,videoModelProfile:()=> 'original-anyflow4',generateLocalH3:generate }),
  } as unknown as Context
  installCodexImageGeneration(ctx, 'win32')
  const tool=registered.get('local_video_generation')!
  const raw={
    imagePrompt:'Two realistic actors standing together in a still hallway.',
    durationSeconds:12,scenes:['One continuous medium shot. Ana looks at the open window. [speaker: Ana]'],
    dialogue:['Mira por la ventana.'],
    nativeAudio:{ language:'Spanish',voice:'Natural Latin American Spanish female voice',soundscape:'Wind',music:'N/A' },
  }
  await expect(tool.execute(raw,videoToolExecutionForTest())).rejects.toThrow('Host native qualification check')
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ durationSeconds:12,scenes:raw.scenes,dialogue:raw.dialogue })
  expect(generate.mock.calls[0]?.[0]).not.toHaveProperty('standaloneSingle15')
})


it('replays an exact Original native 15-second brief after a reference-only rejection',async()=>{
  const registered=new Map<string,CapturedImageTool>()
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host native qualification check')})
  installCodexImageGeneration({
    tools:{ register:(tool:CapturedImageTool&{ name:string })=>{registered.set(tool.name,tool)} },
    get:()=>({ hybridVideoAvailable:()=>true,videoModelProfile:()=> 'original-anyflow4',generateLocalH3:generate }),
  } as unknown as Context, 'win32')
  const tool=registered.get('local_video_generation')!
  const plan={
    imagePrompt:'Two siblings stand together in a dark hallway.',
    durationSeconds:15,scenes:['One continuous shot. Elena looks at the window. [speaker: Elena]'],
    dialogue:['Mira por la ventana.'],
    nativeAudio:{ language:'Spanish',voice:'Latin American Spanish female voice',soundscape:'Wind',music:'N/A' },
  }
  const changed={ ...plan,imagePrompt:'A different hallway with different people.' }
  const human={ type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'text',
    text:'Crea una sola toma continua nativa de 15 segundos.' }] } }
  const call=(callId:string,args:unknown)=>({ type:'tool/call',data:{ callId,name:'local_video_generation',arguments:JSON.stringify(args) } })
  const preview={ type:'tool/media-preview',data:{ callId:'first',kind:'reference',
    previewId:'a'.repeat(64)+':reference:0:'+'b'.repeat(64) } }
  const rejection={ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },
    message:{ source:{ kind:'tool',callId:'first' },content:[{ type:'tool-result',isError:true,content:[{ type:'text',
      text:'Error: No se pudo localizar el hablante en la referencia grupal. Panel seleccionado no confirmado como retrato individual.' }] }] } } }
  const events=[human,call('first',plan),preview,rejection,call('retry',changed)]
  const exec={ callId:'retry',signal:new AbortController().signal,agent:{ options:{ provider:'phoenix-local' },
    session:{ header:{ cwd:tmpdir() },events } } }
  // CI must not depend on the separately licensed files installed on a workstation.
  // The production assertion stays real; only the external file lookup is controlled.
  const guide=vi.spyOn(officialH3Skill,'readOfficialH3PromptSkill')
  try {
    guide.mockReturnValueOnce({ status:'not-configured' })
    await expect(tool.execute(changed,exec)).rejects.toThrow('skill oficial h3-prompt-writing')
    expect(generate).not.toHaveBeenCalled()
    guide.mockReturnValueOnce({ status:'verified',skill:'test fixture',guide:'test fixture' })
    await expect(tool.execute(changed,exec)).rejects.toThrow('Host native qualification check')
    expect(generate).toHaveBeenCalledOnce()
    expect(generate.mock.calls[0]?.[0]).toMatchObject(plan)
    expect(generate.mock.calls[0]?.[0]).not.toHaveProperty('standaloneSingle15')
  } finally {
    guide.mockRestore()
  }
})

it('dispatches native-audio selective repair with the exact same effective Host plan hash inputs',async()=>{
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host reached')})
  const tool=nativeVideoToolForTest(generate)
  const human=(text:string)=>({ type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'text',text }] } })
  const call=(callId:string,args:unknown)=>({ type:'tool/call',data:{ callId,name:'local_video_generation',arguments:JSON.stringify(args) } })
  const media=(callId:string,kind:string,ordinal:number)=>({ type:'tool/media-preview',data:{ callId,kind,ordinal,
    previewId:'a'.repeat(64)+':'+kind+':'+ordinal+':'+'b'.repeat(64) } })
  const plan={ imagePrompt:'Railway station at night',durationSeconds:30,scenes:['Wait','Look','Watch','React','Train arrives'],
    nativeAudio:{ language:'Spanish',voice:'Dominican voices',soundscape:'Station ambience',music:'N/A' } }
  const brief='Crea un corto anime de 30 segundos con tomas aproximadas de seis segundos, español latino y sin música.'
  const base=[human(brief),call('original',plan)]
  const exec=(callId:string,events:readonly { type:string;data:unknown }[])=>({ callId,signal:new AbortController().signal,
    agent:{ options:{ provider:'phoenix-local' },session:{ header:{ cwd:tmpdir() },events } } })
  await expect(tool.execute(plan,exec('original',base))).rejects.toThrow('Host reached')
  const repair={ standaloneRepair:{ ordinal:4,direction:'Preserve the valid previous shots and correct only this one.' } }
  const events=[...base,media('original','accepted',1),media('original','accepted',2),media('original','accepted',3),
    media('original','rejected',4),{ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'original' } },error:{ code:'PHOENIX_H3_QA_TERMINAL' } } },
    human('Repara solo la toma 4 del mismo video; conserva las tres aprobadas.'),call('repair',repair)]
  await expect(tool.execute(repair,exec('repair',events))).rejects.toThrow('Host reached')
  const first=generate.mock.calls[0]?.[0] as Record<string,unknown>
  const { standaloneRepair,...recovered }=generate.mock.calls[1]?.[0] as Record<string,unknown>
  expect(standaloneRepair).toEqual(repair.standaloneRepair)
  expect(first.retainedEventContract).toBe(true)
  expect(recovered).toEqual(first)
  const exact='Repara únicamente la toma 4 del mismo video. Conserva las tomas 1 a 3 aprobadas y continúa el plan original hasta finalizarlo; no empieces otro video.'
  const direct=[...events.slice(0,-2),human(exact),call('direct',{})]
  await expect(tool.execute({},exec('direct',direct))).rejects.toThrow('Host reached')
  const { standaloneRepair:directRepair,...directPlan }=generate.mock.calls[2]?.[0] as Record<string,unknown>
  expect(directRepair).toMatchObject({ ordinal:4 })
  expect(directPlan).toEqual(first)
  const wrong={ standaloneRepair:{ ordinal:3,direction:'Wrong shot' } }
  await expect(tool.execute(wrong,exec('wrong',[...direct.slice(0,-1),call('wrong',wrong)]))).rejects.toThrow(/solicitud autoriza/)
  expect(generate).toHaveBeenCalledTimes(3)
  const terminal={ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'direct' } },error:{ code:'PHOENIX_H3_QA_TERMINAL' } } }
  await expect(tool.execute({},exec('duplicate',[...direct,terminal,call('duplicate',{})]))).rejects.toThrow(/Ya se conservó un candidato/)
  expect(generate).toHaveBeenCalledTimes(3)
})

it('recovers the explicitly empty legacy hybrid videoPrompt from exact validated authored scenes',async()=>{
  const generate=vi.fn(async (_plan:unknown)=>{throw Error('plan captured')})
  const tool=nativeVideoToolForTest(generate)
  const scenes=['Ana walks west.','Ana turns east.']
  const plan={ imagePrompt:'Ana in the valley',durationSeconds:12,scenes,dialogue:['',''] }
  await expect(tool.execute({ ...plan,videoPrompt:'' },videoToolExecutionForTest())).rejects.toThrow('plan captured')
  await expect(tool.execute(plan,videoToolExecutionForTest())).rejects.toThrow('plan captured')
  expect(generate.mock.calls[0]?.[0]).toEqual(generate.mock.calls[1]?.[0])
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ videoPrompt:scenes[0],scenes,dialogue:plan.dialogue })
})

it('rejects obvious English dialogue declared Spanish before Host admission without changing authored words',async()=>{
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host reached')})
  const tool=nativeVideoToolForTest(generate)
  const plan={ imagePrompt:'Two adult actors in a still plaza.',videoPrompt:'Two distinct shots.',durationSeconds:12,
    scenes:['[speaker: Mei] Mei looks at Ruka.','[speaker: Ruka] Ruka smiles.'],
    nativeAudio:{ language:'Spanish',voice:'Latin American Spanish',soundscape:'Wind',music:'N/A' },
    dialogue:["Mei has nothing left, Ruka. It's over.",'No... I just began.'] }
  await expect(tool.execute(plan,videoToolExecutionForTest())).rejects.toThrow(/Toma 1.*idioma.*Toma 2/iu)
  expect(generate).not.toHaveBeenCalled()
  const spanish=['Ruka, ya no me queda nada. Se acabó.','No... apenas comienzo.']
  await expect(tool.execute({ ...plan,dialogue:spanish },videoToolExecutionForTest())).rejects.toThrow('Host reached')
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ dialogue:spanish })
  await expect(tool.execute({ ...plan,nativeAudio:{ ...plan.nativeAudio,language:'English',voice:'Adult English' } },videoToolExecutionForTest())).rejects.toThrow('Host reached')
  expect(generate.mock.calls[1]?.[0]).toMatchObject({ dialogue:plan.dialogue })
})

it('does not let English voice metadata override an explicit Spanish dialogue request',async()=>{
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host reached')})
  const tool=nativeVideoToolForTest(generate)
  const plan={ imagePrompt:'Two adult actors in a still plaza.',videoPrompt:'Ana smiles.',durationSeconds:6,
    scenes:['[speaker: Ana] Ana smiles.'],dialogue:['Good morning.'],
    nativeAudio:{ language:'English',voice:'Adult English female',soundscape:'Wind',music:'N/A' } }
  const request=(text:string)=>({ signal:new AbortController().signal,agent:{ options:{ provider:'phoenix-local' },
    session:{ header:{ cwd:tmpdir() },events:[{ type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'text',text }] } }] } } })
  await expect(tool.execute(plan,request('Haz un video con diálogo en español latino.'))).rejects.toThrow(/idioma.*español/iu)
  expect(generate).not.toHaveBeenCalled()
  await expect(tool.execute(plan,request('Haz un video con diálogo en inglés.'))).rejects.toThrow('Host reached')
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ nativeAudio:plan.nativeAudio,dialogue:plan.dialogue })
})

it('sanitizes stage directions and rejects script/tag leaks inside dialogue before Host admission',async()=>{
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host reached')})
  const tool=nativeVideoToolForTest(generate)
  const plan={ imagePrompt:'Two adult actors in a still plaza.',videoPrompt:'Ana speaks.',durationSeconds:6,
    scenes:['[speaker: Ana] Ana smiles.'],dialogue:['(susurrando) Hola, ya llegué al estudio.'],
    nativeAudio:{ language:'Spanish',voice:'Latin American Spanish',soundscape:'Wind',music:'N/A' } }
  await expect(tool.execute(plan,videoToolExecutionForTest())).rejects.toThrow('Host reached')
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ dialogue:['Hola, ya llegué al estudio.'] })

  await expect(tool.execute({ ...plan,dialogue:['Voice: Adult Spanish. Hola, ya llegué.'] },videoToolExecutionForTest()))
    .rejects.toThrow(/instrucciones internas o etiquetas del guion/iu)
  expect(generate).toHaveBeenCalledTimes(1)
})


it('requires a verified guided candidate for fresh short Original dialogue when the Host enables it, and accepts the same 12s plan without user reauthorization',async()=>{
  const registered=new Map<string,CapturedImageTool>()
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host guided candidate reached')})
  installCodexImageGeneration({
    tools:{ register:(tool:CapturedImageTool&{ name:string })=>{registered.set(tool.name,tool)} },
    get:()=>({ hybridVideoAvailable:()=>true,videoModelProfile:()=> 'original-anyflow4',guidedShortVoiceCandidateAvailable:async()=>true,generateLocalH3:generate }),
  } as unknown as Context,'win32')
  const tool=registered.get('local_video_generation')!
  const raw={ imagePrompt:'Ana stands beside a workbench.',durationSeconds:12,
    scenes:['[cast: Ana] [speaker: Ana] Ana speaks, then closes her mouth.','[cut] [cast: Ana] [anchor: Ana faces the bench.] [speaker: Ana] Ana speaks, then smiles.'],
    dialogue:['Calma, calma.','Ya funciona.'],speakerVoices:[{ speaker:'Ana',voice:'Warm adult Latin American Spanish female voice',speakerAppearance:'adult-woman' }],
    nativeAudio:{ language:'Spanish',voice:'Latin American Spanish female voice',soundscape:'Quiet room',music:'N/A' } }
  await expect(tool.execute(raw,videoToolExecutionForTest())).rejects.toThrow(/actorVoiceGuide: true.*sin pedir otra autorizaci[oó]n/iu)
  expect(generate).not.toHaveBeenCalled()
  await expect(tool.execute({ ...raw,actorVoiceGuide:true },videoToolExecutionForTest())).rejects.toThrow('Host guided candidate reached')
  expect(generate).toHaveBeenCalledOnce()
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ durationSeconds:12,dialogue:raw.dialogue,actorVoiceGuide:true })
})

it('dispatches the actual short guided plan after a portrait rejection of a resumed proposal with no duration',async()=>{
  const registered=new Map<string,CapturedImageTool>()
  const generate=vi.fn(async(_plan:unknown)=>{throw Error('Host exact guided plan reached')})
  installCodexImageGeneration({
    tools:{ register:(tool:CapturedImageTool&{ name:string })=>{registered.set(tool.name,tool)} },
    get:()=>({ hybridVideoAvailable:()=>true,videoModelProfile:()=> 'original-anyflow4',guidedShortVoiceCandidateAvailable:async()=>true,generateLocalH3:generate }),
  } as unknown as Context,'win32')
  const tool=registered.get('local_video_generation')!
  const raw={ imagePrompt:'One boy standing at a workbench.',durationSeconds:6,scenes:['[cast: Ken] [speaker: Ken] Ken speaks and smiles.'],
    dialogue:['Hola, soy Ken.'],actorVoiceGuide:true,speakerVoices:[{ speaker:'Ken',voice:'Playful Latin American Spanish boy',speakerAppearance:'boy' }],
    nativeAudio:{ language:'Spanish',voice:'Latin American Spanish boy',soundscape:'Quiet room',music:'N/A' } }
  const { durationSeconds:_clock,...proposal }=raw
  const call=(callId:string,args:unknown)=>({ type:'tool/call',data:{ callId,name:'local_video_generation',arguments:JSON.stringify(args) } })
  const events=[{ type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'text',text:'Haz un video de seis segundos.' }] } },call('admitted',raw),
    { type:'tool/media-preview',data:{ callId:'admitted',kind:'reference',previewId:'a'.repeat(64)+':reference:0:'+'b'.repeat(64) } },
    call('proposal',{ ...proposal,dialogue:['Hola, amigo.'] }),
    { type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },message:{ source:{ kind:'tool',callId:'proposal' },content:[{ type:'tool-result',isError:true,content:[{ type:'text',text:'Error: No se pudo localizar el hablante en la referencia grupal. Retrato no confirmado.' }] }] } } },
    call('retry',{})]
  const exec={ callId:'retry',signal:new AbortController().signal,agent:{ options:{ provider:'phoenix-local' },session:{ header:{ cwd:tmpdir() },events } } }
  await expect(tool.execute({},exec)).rejects.toThrow('Host exact guided plan reached')
  expect(generate).toHaveBeenCalledOnce()
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ durationSeconds:6,dialogue:raw.dialogue,actorVoiceGuide:true })
})
