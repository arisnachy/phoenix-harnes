import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises'

export function parseVideoBrief(value: unknown): { imagePrompt: string; videoPrompt: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Falta el guion del video.')
  const args = value as Record<string, unknown>
  if (Object.keys(args).some(k => k !== 'imagePrompt' && k !== 'videoPrompt')) throw new Error('Argumento de video no admitido.')
  function prompt(value: unknown): string {
    if (typeof value !== 'string' || value.trim().length < 3 || value.length > 2500 || value.includes('\0')) {
      throw new Error('El guion y la imagen de referencia deben tener entre 3 y 2500 caracteres.')
    }
    return value.trim()
  }
  return { imagePrompt: prompt(args.imagePrompt), videoPrompt: prompt(args.videoPrompt) }
}

export function isVideoMp4(bytes: Buffer): boolean {
  return bytes.length >= 12 && bytes.readUInt32BE(0) >= 12 && bytes.readUInt32BE(0) <= bytes.length
    && bytes.toString('ascii', 4, 8) === 'ftyp'
}

export async function saveWorkspaceVideo(cwd: string, data: Buffer): Promise<string> {
  if (!isVideoMp4(data) || data.length > 30_000_000) throw new Error('MiniMax H3 no devolvió un MP4 válido.')
  let folder = await realpath(resolve(cwd))
  for (const part of ['.artifacts', 'generated-videos']) {
    const p = join(folder, part)
    await mkdir(p).catch((error: unknown) => { if ((error as NodeJS.ErrnoException | undefined)?.code !== 'EEXIST') throw error })
    const entry = await lstat(p)
    if (!entry.isDirectory() || entry.isSymbolicLink() || (await realpath(p)).toLowerCase() !== p.toLowerCase()) {
      throw new Error('La carpeta de resultados del espacio de trabajo no es segura.')
    }
    folder = p
  }
  const path = join(folder, 'minimax-h3-' + randomUUID() + '.mp4')
  await writeFile(path, data, { flag: 'wx' })
  return path
}
