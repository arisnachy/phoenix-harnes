import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { assembleLocalH3Scenes } from './local-h3-assembly.js'

const extract = `import av,sys
with av.open(sys.argv[1]) as src:
    for i,f in enumerate(src.decode(video=0)):
        if i+1==int(sys.argv[2]):
            f.to_image().save(sys.argv[3])
            break
    else: raise ValueError("Missing transition frame")
`
export type Plan = {
  series?: { id: string; episode: number; cast: string }
  imagePrompt: string
  videoPrompt: string
  scenes: string[]
  dialogue?: string[]
  guideWav?: string
  durationSeconds: number
  workspace: string
}
const active = new Set<string>()

/**
 * @param seconds - Requested runtime.
 * @returns Shot lengths at 24 fps.
 */
export function shotLengths(seconds: number): number[] {
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 3600) throw Error('Duración de 5 a 3600 segundos.')
  const lengths: number[] = []
  while (seconds > 15) {
    const n = Math.min(15, seconds - 5)
    lengths.push(n)
    seconds -= n
  }
  return [...lengths, seconds]
}

async function exists(path: string) {
  const info = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
    return undefined
  })
  if (info && (!info.isFile() || info.nlink !== 1 || info.isSymbolicLink())) throw Error('Archivo de producción inválido.')
  return Boolean(info)
}

/**
 * Commit one shot per GPU lease.
 * @param media - Verified hybrid installation.
 * @param plan - Screenplay.
 * @param signal - Cancellation from chat.
 * @param draw - Qwen reference renderer.
 * @param render - Hybrid renderer.
 * @returns Progress or the finished master.
 */
export async function produce(media: { root: string; python: string }, plan: Plan, signal: AbortSignal,
  draw: () => Promise<Buffer>, render: (image: Buffer, prompt: string, seconds: number, previous?: Buffer) => Promise<Buffer>) {
  const lengths = shotLengths(plan.durationSeconds)
  if (plan.scenes.length !== lengths.length) throw Error('Se requiere un guion por toma de ' + lengths.join(', ') + ' segundos.')
  const prompts = plan.scenes.map((scene, i) => [plan.videoPrompt, i
    ? 'Image 1: cast and setting. Continue from image 2.' : 'Image 1: cast and setting.', scene].join('\n'))
  if (prompts.some(p => p.length > 2500)) throw Error('Acorta el guion por toma.')
  const identity = [plan.workspace, plan.imagePrompt, prompts, lengths]
  if (plan.dialogue) {
    if (plan.dialogue.length !== lengths.length || plan.dialogue.some(t => typeof t !== 'string' || t.length > 500 || t.includes('\0'))) {
      throw Error('Diálogo inválido. Usa una línea por toma.')
    }
    identity.push(plan.dialogue)
  }
  const key = createHash('sha256').update(JSON.stringify(plan.series ? [...identity, plan.series] : identity)).digest('hex')
  const castKey = plan.series && createHash('sha256')
    .update(JSON.stringify([plan.workspace, plan.series.id, plan.series.cast])).digest('hex')
  const dir = join(media.root, 'production-' + key)
  if (active.has(dir)) throw Error('Esta producción está en curso.')
  active.add(dir)
  try {
    await mkdir(dir, { recursive: true })
    if ((await lstat(dir)).isSymbolicLink()) throw Error('Ruta de producción inválida.')
    const run = async (script: string, ...args: string[]) => promisify(execFile)(media.python,
      ['-I', '-c', script, ...args], { signal, windowsHide: true, cwd: media.root })
    const commit = async (file: string, data: Buffer | string) => {
      const temp = join(dir, randomUUID())
      await writeFile(temp, data, { signal, flag: 'wx' })
      await rename(temp, file)
    }
    const clips = lengths.map((s, i) => ({ path: join(dir, i + '.mp4'), keepFrames: s * 24,
      ...(plan.dialogue ? { voicePath: plan.dialogue[i]?.trim() ? join(dir, i + '.wav') : '' } : {}),
    }))
    const script = join(dir, 'script.json')
    if (!await exists(script)) await commit(script, JSON.stringify({ ...plan, lengths, clips }, null, 2))
    const master = join(dir, 'master.mp4')
    const total = clips.length
    let rendered = false
    for (const [i, clip] of clips.entries()) {
      if (clip.voicePath && !await exists(clip.voicePath)) {
        const temp = join(dir, randomUUID() + '.wav')
        const code = [
          "$ErrorActionPreference='Stop'",
          'Add-Type -AssemblyName System.Speech',
          '$v=New-Object System.Speech.Synthesis.SpeechSynthesizer',
          '$v.SelectVoiceByHints(0,0,0,[Globalization.CultureInfo]::GetCultureInfo("es-ES"))',
          'if ($v.Voice.Culture.TwoLetterISOLanguageName -ne "es") { throw "Falta una voz en español" }',
          'try { $v.SetOutputToWaveFile($env:H3_FILE); $v.Speak($env:H3_LINE) } finally { $v.Dispose() }',
        ].join(';')
        const shell = join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
        await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')],
          { signal, windowsHide: true, env: { ...process.env, H3_FILE: temp, H3_LINE: plan.dialogue?.[i] } })
        await rename(temp, clip.voicePath)
      }
      if (await exists(clip.path)) continue
      if (rendered) return { completed: i, total }
      const prompt = prompts[i]
      if (!prompt) throw Error('Falta el guion de la toma.')
      const last = clips[i - 1]
      const anchor = join(dir, 'cast.png')
      if (!await exists(anchor)) {
        const library = castKey && join(media.root, 'series-' + castKey + '.png')
        if (library && !await exists(library)) await commit(library, await draw())
        await commit(anchor, library ? await readFile(library) : await draw())
      }
      let previous: Buffer | undefined
      if (last) {
        const frame = join(dir, randomUUID() + '.png')
        await run(extract, last.path, String(last.keepFrames), frame)
        previous = await readFile(frame)
      }
      await commit(clip.path, await render(await readFile(anchor), prompt, clip.keepFrames / 24, previous))
      rendered = true
    }
    if (!await exists(master)) {
      const list = join(dir, 'edit.json')
      if (!await exists(list)) await commit(list, JSON.stringify(clips))
      else if (await readFile(list, 'utf8') !== JSON.stringify(clips)) throw Error('Plan de montaje modificado.')
      const temp = join(dir, randomUUID() + '.mp4')
      await run(assembleLocalH3Scenes, list, temp)
      await rename(temp, master)
    }
    return { completed: total, total, master }
  } finally {
    active.delete(dir)
  }
}
