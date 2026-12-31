/** OneNote Desktop: fixed local COM workflow for newly authored sections only. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'

/** Local native note creation contract. The worker verifies the authored section before returning. */
export interface OneNoteBackend {
  create(input: { title: string; body: string }, signal: AbortSignal): Promise<{
    data: Buffer
    sha256: string
    verified: boolean
  }>
}
const LIMIT = 24 * 1024 * 1024
const SIGNATURE = Buffer.from('e4525c7b8cd8a74daeb15378d02996d3', 'hex')
/** The MS-ONESTORE signature is a sanity check, not proof of native readability.
 * @param data - Local section bytes.
 * @returns Whether the section has the expected bounded OneNote signature.
 */
export function hasOneNoteSignature(data: Buffer): boolean {
  return data.length >= 1024 && data.length <= LIMIT && data.subarray(0, 16).equals(SIGNATURE)
}

// User content is passed only as JSON on stdin; never interpolate it into a command.
const WORKER = String.raw`
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$r = [Console]::In.ReadToEnd() | ConvertFrom-Json
$root = [IO.Path]::GetFullPath([string]$r.root)
if ($root -notmatch '^[A-Za-z]:\\' -or -not (Test-Path -LiteralPath $root -PathType Container) -or
    [IO.Path]::GetFileName($root) -notlike 'phoenix-onenote-*') { throw 'Invalid private work folder' }
if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected work folder link' }
$book = Join-Path $root 'Notebook'
$section = Join-Path $book 'Section.one'
if (Test-Path -LiteralPath $book) { throw 'Refusing to reuse a notebook' }
$ns = 'http://schemas.microsoft.com/office/onenote/2013/onenote'
$title = [string]$r.title
$lines = ([string]$r.body) -split '\n'
if ($title.Length -eq 0 -or $title.Length -gt 180 -or ([string]$r.body).Length -gt 32000) { throw 'Invalid note size' }
function Read-Xml([string]$xml) {
  if ([string]::IsNullOrWhiteSpace($xml) -or $xml.Length -gt 524288) { throw 'Invalid OneNote XML size' }
  $settings = [Xml.XmlReaderSettings]::new()
  $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
  $settings.XmlResolver = $null
  $settings.MaxCharactersInDocument = 524288
  $reader = [Xml.XmlReader]::Create([IO.StringReader]::new($xml), $settings)
  try {
    $doc = [Xml.XmlDocument]::new()
    $doc.XmlResolver = $null
    $doc.Load($reader)
    return ,$doc
  } finally { $reader.Dispose() }
}
function Assert-Hierarchy($app, [string]$id, [string]$kind, [string]$path) {
  [string]$xml = ''
  $app.GetHierarchy($id, 0, [ref]$xml, 2)
  $doc = Read-Xml $xml
  $manager = [Xml.XmlNamespaceManager]::new($doc.NameTable)
  $manager.AddNamespace('one', $ns)
  $nodes = @($doc.SelectNodes('//one:' + $kind, $manager) | Where-Object { $_.GetAttribute('ID') -eq $id })
  if ($nodes.Count -ne 1) { throw 'Unverified local OneNote identity' }
  $actual = [IO.Path]::GetFullPath($nodes[0].GetAttribute('path')).TrimEnd('\')
  if (-not [string]::Equals($actual, $path.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
    throw 'OneNote path differs from the private target'
  }
}
function Plain-Text([string]$html) {
  return [Net.WebUtility]::HtmlDecode(($html -replace '<[^>]*>', '')).Replace([char]160, [char]32)
}
$app = $null
[string]$bookId = ''; [string]$sectionId = ''; [string]$pageId = ''
[string]$before = ''; [string]$after = ''; $ownedBook = $false; $closed = $false
try {
  $app = New-Object -ComObject OneNote.Application
  $app.OpenHierarchy($book, '', [ref]$bookId, 1)
  if ([string]::IsNullOrWhiteSpace($bookId) -or -not (Test-Path -LiteralPath $book -PathType Container)) {
    throw 'Local OneNote notebook not created'
  }
  Assert-Hierarchy $app $bookId 'Notebook' $book
  $ownedBook = $true
  $app.OpenHierarchy($section, '', [ref]$sectionId, 3)
  if ([string]::IsNullOrWhiteSpace($sectionId)) { throw 'Local OneNote section not created' }
  Assert-Hierarchy $app $sectionId 'Section' $section
  $app.CreateNewPage($sectionId, [ref]$pageId, 1)
  $app.GetPageContent($pageId, [ref]$before, 0, 2)
  $doc = Read-Xml $before
  if ($doc.DocumentElement.NamespaceURI -ne $ns -or $doc.DocumentElement.LocalName -ne 'Page' -or
      $doc.DocumentElement.GetAttribute('ID') -ne $pageId) { throw 'Unverified new page identity' }
  $expected = [datetimeoffset]::Parse($doc.DocumentElement.GetAttribute('lastModifiedTime'),
    [Globalization.CultureInfo]::InvariantCulture).UtcDateTime
  if ($expected.Year -lt 2000) { throw 'Invalid new page timestamp' }
  $safeId = [Security.SecurityElement]::Escape($pageId)
  $escapedTitle = [Net.WebUtility]::HtmlEncode($title)
  $paragraphs = @($lines | ForEach-Object {
    '<one:OE><one:T><![CDATA[' + [Net.WebUtility]::HtmlEncode($_) + ']]></one:T></one:OE>'
  }) -join ''
  $page = '<one:Page xmlns:one="' + $ns + '" ID="' + $safeId + '"><one:Title><one:OE><one:T><![CDATA[' +
    $escapedTitle + ']]></one:T></one:OE></one:Title><one:Outline><one:OEChildren>' +
    $paragraphs + '</one:OEChildren></one:Outline></one:Page>'
  $app.UpdatePageContent($page, $expected, 2, $false)
  $app.GetPageContent($pageId, [ref]$after, 0, 2)
  $result = Read-Xml $after
  if ($result.DocumentElement.GetAttribute('ID') -ne $pageId) { throw 'Readback page differs' }
  $manager = [Xml.XmlNamespaceManager]::new($result.NameTable)
  $manager.AddNamespace('one', $ns)
  $t = @($result.SelectNodes('/one:Page/one:Title/one:OE/one:T', $manager) | ForEach-Object { Plain-Text $_.InnerText }) -join ''
  $b = @($result.SelectNodes('/one:Page/one:Outline/one:OEChildren/one:OE/one:T', $manager) | ForEach-Object { Plain-Text $_.InnerText })
  if ($t -cne $title -or $b.Count -ne $lines.Count) { throw 'OneNote readback shape differs' }
  for ($i=0; $i -lt $lines.Count; $i++) {
    if ($b[$i] -cne $lines[$i]) { throw 'OneNote did not preserve the literal paragraph' }
  }
  $app.CloseNotebook($bookId)
  $closed = $true
  $file = Get-Item -LiteralPath $section
  if ($file.Length -lt 1024 -or $file.Length -gt 25165824 -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Invalid local section bytes'
  }
  # Do not depend on PowerShell profile/module paths inherited from a different shell.
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($section)
  try { $digest = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $sha.Dispose() }
  [ordered]@{ verified=$true; closed=$true; bytes=$file.Length; sha256=$digest } | ConvertTo-Json -Compress
} finally {
  if ($null -ne $app) {
    if ($ownedBook -and -not $closed) { try { $app.CloseNotebook($bookId) } catch {} }
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)
  }
}
`

function localPowerShell(): string | undefined {
  if (process.platform !== 'win32') return undefined
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const exe = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const installed = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].some(root =>
    root && existsSync(join(root, 'Microsoft Office', 'root', 'Office16', 'ONENOTE.EXE')))
  return installed && existsSync(exe) ? exe : undefined
}

function within(root: string, target: string): boolean {
  const delta = relative(root, target)
  return !!delta && !delta.startsWith('..') && !isAbsolute(delta)
}

function invoke(exe: string, request: object, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
      Buffer.from(WORKER, 'utf16le').toString('base64')], {
      encoding: 'utf8', windowsHide: true, signal, timeout: 35_000, maxBuffer: 128 * 1024,
    }, (error, stdout) => {
      if (error) reject(new Error('Local OneNote could not create and verify an isolated section. No existing notebook was selected.'))
      else resolve(stdout.trim())
    })
    child.stdin?.on('error', () => { /* The process callback reports execution failure. */ })
    child.stdin?.end(JSON.stringify(request), 'utf8')
  })
}

/** Only expose a native backend on an installed local Windows Office desktop.
 * @returns The available local backend, or null on unsupported machines.
 */
export function localOneNoteBackend(): OneNoteBackend | null {
  const exe = localPowerShell()
  if (!exe) return null
  return { async create(input, signal) {
    signal.throwIfAborted()
    const temp = await realpath(tmpdir())
    const root = await realpath(await mkdtemp(join(temp, 'phoenix-onenote-')))
    if (!within(temp, root)) throw Error('OneNote private folder escaped the local temporary root.')
    const path = join(root, 'Notebook', 'Section.one')
    let closed = false
    try {
      const raw = await invoke(exe, { root, ...input }, signal)
      const receipt: unknown = JSON.parse(raw)
      if (!receipt || typeof receipt !== 'object') throw Error('Invalid OneNote receipt.')
      const result = receipt as Record<string, unknown>
      closed = result.closed === true
      if (!closed || result.verified !== true || typeof result.sha256 !== 'string'
        || typeof result.bytes !== 'number' || result.bytes > LIMIT) throw Error('Unverified native OneNote output.')
      const file = await lstat(path)
      if (!file.isFile() || file.isSymbolicLink() || !within(root, await realpath(path))
        || file.size !== result.bytes || file.size > LIMIT) throw Error('OneNote section identity changed.')
      const data = await readFile(path, { signal })
      const sha256 = createHash('sha256').update(data).digest('hex')
      if (!hasOneNoteSignature(data) || sha256 !== result.sha256 || data.length !== result.bytes)
        throw Error('Native OneNote section digest differs from its receipt.')
      return { data, sha256, verified: true }
    } finally {
      // Only the newly created, realpath-checked temp tree may be removed.
      // On a hung COM call the application can still own this notebook; don't force deletion.
      if (closed && within(temp, root)) {
        try {
          const owned = await lstat(root)
          if (owned.isDirectory() && !owned.isSymbolicLink() && await realpath(root) === root)
            await rm(root, { recursive: true, force: true })
        } catch { /* Do not force cleanup of a changed or locked path. */ }
      }
    }
  } }
}
