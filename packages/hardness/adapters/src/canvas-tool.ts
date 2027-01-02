import { consumeNativeCanvasWrite, defineTool, type ToolDefinition, type ToolRunContext } from '@phoenix-ai/dsh-tools'
import type { ContentBlock } from '@phoenix-ai/dsh-llm'
import { createHash } from 'node:crypto'
import { readWorkspaceGameHtml } from './game-tool.ts'
import { inspectWebsiteAgentReadiness } from './website-agent-readiness.ts'


type WebsiteImage = Extract<ContentBlock, { type: 'image' }>['attachment']
type AssetReader = (ref: WebsiteImage, signal: AbortSignal) => Promise<{ ref: WebsiteImage; data: Uint8Array }>
const MAX_WEBSITE_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_WEBSITE_ASSET_BYTES = 12 * 1024 * 1024
const WEBSITE_AGENT_GUIDANCE=' Keep meaningful text, headings, navigation and labels present in the initial HTML without JavaScript. '
  +'Use parseable Schema.org JSON-LD only for verified visible facts; never invent a canonical URL, price, address, rating, API or booking action. '
  +'The native static audit returns issue codes and factual metadata counts; fix meaningful issues without altering design. '
  +'Respect authored noindex/privacy. A local preview is not publicly discoverable or evidence of an action endpoint. '
  +'For public discovery use only an explicitly approved deployed domain with canonical, robots and sitemap verification. '
  +'Use a real authorized backend/API or optional compatible WebMCP for agent actions; never submit a preview form or claim a fake receipt.'
function websiteReadiness(html: string) {
  const agentReadiness = inspectWebsiteAgentReadiness(html)
  return { agentReadiness, agentReadabilityVerified: agentReadiness.localAgentReadable,
    publicDiscoveryVerified: false, agentActionsVerified: false }
}

/** Resolve only actual current-turn user images and successful native generation results. */
function currentWebsiteImages(exec: ToolRunContext): WebsiteImage[] {
  const events = exec.agent?.session.events ?? []
  const start = events.findLastIndex(event => event.type === 'turn/start')
  if (start < 0) return []
  const current = events.slice(start + 1)
  const images = new Map<string, WebsiteImage>()
  const add = (blocks: readonly ContentBlock[]) => {
    for (const block of blocks) {
      if (block.type !== 'image') continue
      const ref = block.attachment
      if (ref.name === 'referencia-original-del-usuario.webp') continue
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(ref.mediaType)
        || ref.bytes <= 0 || ref.width <= 0 || ref.height <= 0) continue
      images.set(String(ref.attachmentId), ref)
    }
  }
  for (const event of current) {
    if (event.type === 'user/message' && event.data.source.kind === 'user') add(event.data.content)
    if (event.type !== 'tool/result' || event.data.error || event.data.message.content[0]?.isError) continue
    const call = current.findLast(item => item.type === 'tool/call'
      && item.data.callId === event.data.message.source.callId)
    if (call?.type === 'tool/call' && call.data.name === 'image_generation')
      add(event.data.message.content[0]?.content ?? [])
  }
  return [...images.values()]
}

async function embedWebsiteImages(html: string, exec: ToolRunContext, reader?: AssetReader) {
  const indices = new Set([...html.matchAll(/phoenix-image:([1-9][0-9]*)\b/gu)].map(match => Number(match[1])))
  if (indices.size > 6) throw new Error('Too many website image slots; use at most six.')
  const images = currentWebsiteImages(exec)
  let total = 0
  const completed = new Map<number, string>()
  const receipts: string[] = []
  for (const index of indices) {
    const ref = images[index - 1]
    if (!ref || ref.bytes > MAX_WEBSITE_IMAGE_BYTES || total + ref.bytes > MAX_WEBSITE_ASSET_BYTES)
      throw new Error('Unresolved or oversized website image slot: ' + String(index))
    const store = exec.agent?.ctx.get('attachments')
    const read = reader ?? (store ? (asset: WebsiteImage, signal: AbortSignal) => store.readImage(asset, signal) : undefined)
    if (!read) throw new Error('Website image store is unavailable.')
    exec.signal.throwIfAborted()
    const stored = await read(ref, exec.signal)
    if (stored.ref.attachmentId !== ref.attachmentId || stored.ref.mediaType !== ref.mediaType
      || stored.data.byteLength !== ref.bytes)
      throw new Error('Website image receipt does not match stored bytes.')
    total += stored.data.byteLength
    const bytes = Buffer.from(stored.data)
    const signatureMatches = ref.mediaType === 'image/png'
      ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : ref.mediaType === 'image/jpeg'
        ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
        : bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    if (!signatureMatches) throw new Error('Website image bytes do not match the verified format.')
    completed.set(index, 'data:' + ref.mediaType + ';base64,' + bytes.toString('base64'))
    receipts.push(String(index) + ':' + createHash('sha256').update(bytes).digest('hex'))
  }
  const embedded = html.replace(/phoenix-image:([1-9][0-9]*)\b/gu, (marker, slot: string) => completed.get(Number(slot)) ?? marker)
  if (embedded.includes('phoenix-image:')) throw new Error('Unresolved website image placeholder.')
  if (Buffer.byteLength(embedded) > 16 * 1024 * 1024) throw new Error('Website preview exceeds the 16 MiB limit.')
  return { html: embedded, receipts }
}
/** Dedicated MIME used to route Phoenix canvases into the chat conversation. */
export const PHOENIX_CANVAS_MIME = 'application/vnd.phoenix.canvas+html'
export const PHOENIX_WEBSITE_MIME = 'application/vnd.phoenix.website+html'

/**
 * Create Phoenix's model-facing interactive canvas artifact.
 *
 * A Phoenix canvas is an HTML mini-app or visual composition that must be
 * presented inside Phoenix itself. It is deliberately distinct from editor-
 * specific ".canvas.tsx" files or Cursor/Codex canvas folders.
 * @param reader - Optional verified attachment reader for isolated testing.
 * @returns Tool definition for self-contained, in-chat HTML experiences.
 */
export function createPhoenixCanvasTool(reader?: AssetReader): ToolDefinition {
  return defineTool({
    name: 'phoenix_canvas',
    description: 'Create an inline HTML mini-app whenever interaction adds material value to the answer, even without an explicit HTML request: calculators, simulations, explorations, educational demonstrations, timelines with controls, what-if scenarios, and functional prototypes. Choose by intent, not keywords; use plain text for ordinary conversation and native components when sufficient. For supported native length converters in chat, especially when HTML is excluded, emit fenced generative-ui smart_form with unitConversion instead of calling this HTML tool. Keep it compact, accessible, responsive, self-contained and functional using inline CSS and JavaScript; do not use external CDNs, invented data, or unnecessary tools. NEVER use phoenix_canvas for an ordinary chart (line, bar, pie, time series) or data dashboard, nor to fake an interactive 3D model with a static image; use phoenix_studio3d for orbitable geometry or spatially useful 3D product/showroom/interior scenes in apps; ordinary UI stays in phoenix_canvas: prefer phoenix_visualize for structured charts, because external JS/CSS CDNs are blocked by the iframe security policy and may show an empty screen. A simple fictional chart is one phoenix_visualize call with chartType:line and demo:true. For assistant-generated clinical scales, choose native declarative generative-ui instead of this HTML tool when possible: a fenced JSON object with component=scale_form, version=1, props={title,items:[{id,question,options:[{label,score}]}],bands:[{max,label,tone}]}; score choices must be distinct and real clinical instruments need validated scoring sources. For editable spreadsheet replies, prefer native component=spreadsheet, version=1, props={id,title,columns:[string],rows:[[string]]}; formula cells may use =B2*C2 or =SUM(D2:D5). CSV import/export exists, but do not claim full XLSX support. Native interactions never trigger an LLM round trip. The canvas renders directly inside Phoenix, inside the chat conversation with automatic height; do not open a side workspace or editor file and do not create a Cursor/Codex .canvas.tsx file. For a preview, demo, form, scale or local calculator, delivery completes the request: all subsequent interactions and calculations run inside the HTML with local JavaScript, without model calls. Do not spawn teammates, reopen QA, browse or audit the canvas after delivery. Exception: a professional website uses purpose=website. It is an early preview, not completion. Create distinct art direction appropriate to its audience and business; use actual authorized user images and images produced by native image_generation in this turn, referenced by phoenix-image:1, phoenix-image:2 etc. in order of receipt. The Host embeds those verified bytes without external URLs. Inspect the actual page at desktop and mobile widths, fix meaningful defects, and deliver the verified site.' + WEBSITE_AGENT_GUIDANCE + ' If a native write already returned a Canvas receipt in this turn for a mini-app, use receipt_id and purpose=mini-app without repeating html; never guess or use a file path as receipt. Set continueAfterDisplay=true ONLY if the user explicitly requested additional work after presenting an ordinary mini-app.',
    parameters: {
      title: {
        type: 'string',
        required: true,
        description: 'Short user-facing canvas title.',
      },
      html: {
        type: 'string',
        description: 'Complete HTML or an HTML fragment for the canvas. Inline CSS and JavaScript are supported inside the sandbox. '
          + 'For a deliberate complete palette use <meta name="phoenix-ui-palette" content="authored"> in the head '
          + 'and pair every foreground with its actual background; use content="host" for ordinary themed forms. '
          + 'Keep controls and full numeric outputs readable at 390px and at desktop widths, including large values, '
          + 'by choosing responsive layout and contrast in both light and dark user themes.',
      },
      receipt_id: { type: 'string', description: 'Instead of html, exact opaque current-turn Canvas receipt returned by native write; purpose=mini-app is required.' },
      purpose: { type: 'string', enum: ['website', 'mini-app'], description: 'Use website for a professional website preview that needs browser visual and functional QA; ordinary mini-apps retain fast completion.' },
      interactive: {
        type: 'boolean',
        description: 'Defaults to true. For simulations and interactive controls set true: editable inputs must update actual local state and derived output, not just appearance.',
      },
      continueAfterDisplay: {
        type: 'boolean',
        description: 'Default false: finish the turn after showing a self-contained canvas. Set true only if the user explicitly requested separate work after presentation (for example, saving or deploying it).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          artifactId: { type: 'string', required: true },
          title: { type: 'string', required: true },
          html: { type: 'string' },
          visualQualityVerified: { type: 'boolean' },
          agentReadabilityVerified: { type: 'boolean' },
          agentReadiness: { type: 'object', additionalProperties: true },
          publicDiscoveryVerified: { type: 'boolean' },
          agentActionsVerified: { type: 'boolean' },
          imageReceipts: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.visualQualityVerified === false
          ? `Website preview in Phoenix: ${value.title}. Exact attachment artifact ID: ${value.artifactId}. Embedded image receipts: ${value.imageReceipts?.join(', ') ?? 'none'}. Visual and functional review still required. Static audit: ${JSON.stringify(value.agentReadiness)}. Public discovery and real actions are not yet verified.`
          : `Canvas ready in Phoenix: ${value.title}. Exact attachment artifact ID: ${value.artifactId}.`,
      }],
      presentationMeta: (args, value) => ({
        artifact: {
          id: value.artifactId,
          mime: args.purpose === 'website' ? PHOENIX_WEBSITE_MIME : PHOENIX_CANVAS_MIME,
          title: value.title,
          data: value.html ?? args.html ?? '',
          executable: args.interactive !== false,
        },
      }),
    },
    async execute(args, exec) {
      const title = args.title.trim()
      if (title.length === 0) throw new Error('title must be a non-empty string')
      if (args.receipt_id !== undefined && (args.html !== undefined || args.purpose !== 'mini-app')) throw Error('CANVAS_HTML_RECEIPT_UNVERIFIABLE')
      const html = args.receipt_id === undefined ? args.html : consumeNativeCanvasWrite(exec.agent?.ctx.get('tools'), exec, args.receipt_id)
      if (typeof html !== 'string' || html.trim().length === 0) throw new Error('html must be a non-empty string')
      if (args.purpose === 'website') {
        const prepared = await embedWebsiteImages(html, exec, reader)
        return {
          artifactId: 'phoenix-canvas:' + String(exec.callId), title,
          html: prepared.html, imageReceipts: prepared.receipts, visualQualityVerified: false,
          ...websiteReadiness(prepared.html),
        }
      }
      // Stop the model loop after a self-contained preview: the renderer owns later interactions.
      // Explicitly requested follow-up work may opt out without affecting ordinary delivery.
      if (args.continueAfterDisplay !== true) exec.concludeTurn()
      return Promise.resolve({
        artifactId: `phoenix-canvas:${String(exec.callId)}`,
        title,
        ...(args.receipt_id === undefined ? {} : { html }),
      })
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: `Canvas · ${args.title}`,
        kind: 'read',
        rawInput: 'Phoenix inline chat canvas',
      }
    },
  })
}

/** Independent native preview entrypoint for an already-authored local HTML website.
 * @returns Website artifact tool with the same local image admission and sandbox.
 */
export function createPhoenixWebsitePreviewTool(): ToolDefinition {
  return defineTool({
    name: 'phoenix_website_preview',
    description: 'Use when the general phoenix_canvas tool is unavailable or the user asks for a website saved as a local file. '
      + 'Create the actual self-contained HTML/CSS/JS file first with the authorized workspace tools. '
      + 'Native preview embeds current-turn image_generation or user image receipts as phoenix-image:1, phoenix-image:2. '
      + 'No external resources; inspect the rendered result at desktop and mobile widths before claiming it is finished.'
      + WEBSITE_AGENT_GUIDANCE,
    parameters: {
      title: { type: 'string', required: true, description: 'Short website title.' },
      file_path: { type: 'string', required: true, description: 'Actual self-contained HTML file inside the current workspace.' },
      interactive: { type: 'boolean', description: 'Allow authored local JavaScript, default true.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          artifactId: { type: 'string', required: true },
          title: { type: 'string', required: true },
          html: { type: 'string', required: true },
          imageReceipts: { type: 'array', items: { type: 'string' }, required: true },
          visualQualityVerified: { type: 'boolean', required: true },
          agentReadabilityVerified: { type: 'boolean', required: true },
          agentReadiness: { type: 'object', additionalProperties: true, required: true },
          publicDiscoveryVerified: { type: 'boolean', required: true },
          agentActionsVerified: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: 'Native website preview ready: ' + value.title + '. Exact attachment artifact ID: ' + value.artifactId + '. Visual and functional review still required. '
          + 'Static audit: ' + JSON.stringify(value.agentReadiness) + '. Public discovery and real actions are not yet verified.',
      }],
      presentationMeta: (args, value) => ({
        artifact: { id: value.artifactId, mime: PHOENIX_WEBSITE_MIME, title: value.title,
          data: value.html, executable: args.interactive !== false },
      }),
    },
    async execute(args, exec) {
      const title = args.title.trim()
      if (!title) throw new Error('title must be a non-empty string')
      exec.signal.throwIfAborted()
      const source = readWorkspaceGameHtml(args.file_path, exec.agent?.session.header.cwd ?? '')
      const prepared = await embedWebsiteImages(source, exec)
      return { artifactId: 'phoenix-website:' + String(exec.callId), title,
        html: prepared.html, imageReceipts: prepared.receipts, visualQualityVerified: false,...websiteReadiness(prepared.html) }
    },
    presentCall(args) {
      return { card: 'generic', title: 'Web Studio · ' + args.title, kind: 'read', rawInput: 'Native website preview' }
    },
  })
}
