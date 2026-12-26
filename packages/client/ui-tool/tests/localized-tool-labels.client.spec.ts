// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { RunningToolCall } from '@phoenix-ai/dsh-client-runtime/client'
import type { TranslateNS } from '@phoenix-ai/dsh-client-ui-slots'
import { en, es, zh } from '../../ui-conversation/src/client/locales.ts'
import { localizeToolDescription } from '../src/client/tool/models/tool-description-locale.ts'
import { toolRowModel, localizedToolTitle } from '../src/client/tool/models/tool-call-model.ts'

const run = (name: string, argsRaw: string): RunningToolCall => ({
  callId: 'localized-c1', name, argsRaw, turn: 1, step: 1, time: 1, callView: null, subCalls: [],
})
const lookup = (dictionary: Record<string, string>) => ((key: string) => dictionary[key] ?? key) as TranslateNS<'conversation'>
const esT = lookup(es)
const enT = lookup(en)
const zhT = lookup(zh)

describe('localized tool display labels', () => {
  it('uses a neutral localized heading for the observed English shell description while retaining raw arguments', () => {
    const description = 'Find accept and video.mp4 handling in receipts'
    expect(localizeToolDescription(description, 'bash', esT)).toEqual({ summary: 'Actividad de terminal', replaced: true })
    expect(localizeToolDescription(description, 'bash', enT)).toEqual({ summary: description, replaced: false })
    expect(localizeToolDescription('List files', 'bash', esT)).toEqual({ summary: 'Actividad de terminal', replaced: true })
    expect(localizeToolDescription('List files', 'bash', enT)).toEqual({ summary: 'List files', replaced: false })
    expect(localizeToolDescription('"List files"', 'bash', esT)).toEqual({ summary: '"List files"', replaced: false })
    expect(localizeToolDescription('List', 'bash', esT)).toEqual({ summary: 'List', replaced: false })
    expect(localizeToolDescription(description, 'code', zhT)).toEqual({ summary: '代码操作', replaced: true })
    const block = run('pwsh', JSON.stringify({ command: 'Get-ChildItem video.mp4', description }))
    const row = toolRowModel('pwsh', block, undefined, undefined, esT)
    expect(row.description).toBe(description)
    expect(JSON.parse(row.body ?? '').description).toBe(description)
    expect(JSON.parse(row.body ?? '').command).toBe('Get-ChildItem video.mp4')
  })

  it('keeps correct localized prose, quoted titles, commands, identifiers and ambiguous fragments unchanged', () => {
    for (const description of [
      'Buscar el archivo video.mp4 en los recibos',
      'Revisar el título "Find accept and handling in receipts"',
      'Comprobar `find and video.mp4 in receipts`',
      'C:\\Users\\User\\Find and receipts.mp4',
      'Get-Process | Where-Object',
      'Build status',
      'Revisar SQL handling',
      'John and Mary',
    ]) expect(localizeToolDescription(description, 'bash', esT)).toEqual({ summary: description, replaced: false })
    expect(localizeToolDescription('Find accept and video.mp4 handling in receipts', 'search', esT).replaced).toBe(false)
    expect(localizeToolDescription('Buscar el archivo video.mp4 en los recibos', 'bash', enT)).toEqual({ summary: 'Terminal activity', replaced: true })
    expect(localizeToolDescription('搜索文件并检查收据', 'bash', zhT)).toEqual({ summary: '搜索文件并检查收据', replaced: false })
    expect(localizeToolDescription('搜索文件并检查收据', 'bash', esT)).toEqual({ summary: 'Actividad de terminal', replaced: true })
    const command = run('pwsh', '{"command":"Find accept and video.mp4 handling in receipts"}')
    expect(toolRowModel('pwsh', command, undefined, undefined, esT).description).toBeUndefined()
  })

  it('uses the configured locale without translating or changing the raw tool command, description or path', () => {
    const command = 'Get-ChildItem -LiteralPath "C:\\Videos\\video.mp4"'
    const description = 'Buscar video.mp4 en los recibos'
    const args = JSON.stringify({ command, description })
    const block = run('pwsh', args)
    const spanish = toolRowModel('pwsh', block, undefined, undefined, esT)
    expect(spanish.title).toBe('PowerShell')
    expect(spanish.summary).toBe(description)
    expect(JSON.parse(spanish.body ?? '')).toEqual({ command, description })
    expect(block.argsRaw).toBe(args)
    expect(toolRowModel('pwsh', block, undefined, undefined, enT).title).toBe('Pwsh')
    expect(toolRowModel('pwsh', block, undefined, undefined, zhT).title).toBe('PowerShell')
  })

  it('localizes all built-in generic activity families and keyed search labels', () => {
    const cases = [
      ['bash', 'Ejecutando'], ['read', 'Leyendo'], ['edit', 'Editando'],
      ['write', 'Escribir'], ['run_code', 'Código'], ['web_search', 'Buscar'],
      ['cordis_runtime_inspect', 'Inspeccionar'], ['cordis_run', 'Ejecutar complemento Cordis'],
      ['cordis_stop', 'Detener complemento Cordis'], ['cordis_undefine', 'Eliminar complemento Cordis'],
    ] as const
    for (const [tool, expected] of cases) {
      expect(toolRowModel(tool, run(tool, '{"path":"src/app.ts"}'), undefined, undefined, esT).title).toBe(expected)
    }
    expect(localizedToolTitle('grep', 'Grep', esT)).toBe('Buscar coincidencias')
    expect(localizedToolTitle('glob', 'Glob', esT)).toBe('Buscar archivos')
    expect(localizedToolTitle('web_fetch', 'Fetch', esT)).toBe('Consultar página')
    expect(toolRowModel('custom_probe', run('custom_probe', '{}'), undefined, undefined, esT).title).toBe('custom_probe')
    expect(localizedToolTitle('Search', 'Search', esT)).toBe('Search')
  })
})
