/** OneNote Desktop: fixed local COM workflow for newly authored sections only. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'

/** Input for an append-only copy of a selected local section; never a source pathname. */
export interface OneNoteAppendInput {
  data: Buffer
  sourceSha256: string
  title: string
  body: string
}
/** Native verification receipt for one appended page, including full source identity. */
export interface OneNoteAppendResult {
  data: Buffer
  sha256: string
  verified: boolean
  sourceSha256: string
  oldPageCount: number
  newPageCount: number
  oldTextPreserved: boolean
  newTextVerified: boolean
}

/** Native OneNote backend. The worker verifies the section before returning. */
export interface OneNoteBackend {
  append?: (input: OneNoteAppendInput, signal: AbortSignal) => Promise<OneNoteAppendResult>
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
function Read-Hierarchy($app, [string]$id, [int]$scope) {
  if ([string]::IsNullOrWhiteSpace($id)) { throw 'Missing private OneNote identity' }
  for ($attempt = 0; $attempt -lt 8; $attempt++) {
    [string]$raw = ''
    try { $app.GetHierarchy($id, $scope, [ref]$raw, 2); return ,(Read-Xml $raw) }
    catch {
      $e = $_.Exception
      while ($null -ne $e.InnerException) { $e = $e.InnerException }
      if (('{0:X8}' -f $e.HResult) -ne '8004201D' -or $attempt -eq 7) { throw }
      Start-Sleep -Milliseconds 500
    }
  }
}
function File-Digest([string]$path) {
  $file = Get-Item -LiteralPath $path
  if ($file.PSIsContainer -or $file.Length -lt 1024 -or $file.Length -gt 25165824 -or
      ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid local OneNote file' }
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($path)
  try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $sha.Dispose() }
}
function Page-Ids($app, [string]$sectionId) {
  Assert-Hierarchy $app $sectionId 'Section' $section
  $doc = Read-Hierarchy $app $sectionId 4
  $m = [Xml.XmlNamespaceManager]::new($doc.NameTable)
  $m.AddNamespace('one', $ns)
  $nodes = @($doc.SelectNodes('//one:Section', $m) | Where-Object { $_.GetAttribute('ID') -eq $sectionId })
  if ($nodes.Count -ne 1) { throw 'Unverified copied section page list' }
  $ids = @($nodes[0].SelectNodes('one:Page', $m) | ForEach-Object { $_.GetAttribute('ID') })
  if ($ids.Count -gt 32 -or ($ids | Where-Object { [string]::IsNullOrWhiteSpace($_) }) -or
      @($ids | Sort-Object -Unique).Count -ne $ids.Count) { throw 'Invalid copied page list' }
  return $ids
}
function Read-TextFingerprint($app, [string]$id) {
  [string]$raw = ''
  $app.GetPageContent($id, [ref]$raw, 0, 2)
  $doc = Read-Xml $raw
  if ($doc.DocumentElement.LocalName -ne 'Page' -or $doc.DocumentElement.NamespaceURI -ne $ns -or
      $doc.DocumentElement.GetAttribute('ID') -ne $id) { throw 'Unverified copied page identity' }
  # This first append feature deliberately supports text-only sections. Never open
  # embedded files/links, request binary content, or claim visual preservation.
  $safe = @('Page','Title','OE','T','Outline','OEChildren','Position','Size','PageSettings','PageSize',
    'RuleLines','PageMargins','QuickStyleDef','TagDef','Tag','List','Bullet','Number','DateTime','Meta','PageResolution')
  foreach ($element in $doc.SelectNodes('//*')) {
    # Native OneNote inserts the empty default page-size marker into ordinary notes.
    $defaultPageSize = $element.LocalName -eq 'Automatic' -and $element.ParentNode.LocalName -eq 'PageSize' -and
      $element.ParentNode.NamespaceURI -eq $ns -and $element.Attributes.Count -eq 0 -and $element.ChildNodes.Count -eq 0
    if ($element.NamespaceURI -ne $ns -or ($safe -notcontains $element.LocalName -and !$defaultPageSize)) {
      throw 'Unsupported non-text OneNote page content'
    }
  }
  $m = [Xml.XmlNamespaceManager]::new($doc.NameTable)
  $m.AddNamespace('one', $ns)
  $texts = @($doc.SelectNodes('//one:T', $m) | ForEach-Object {
    $html = [string]$_.InnerText
    foreach ($tag in [Regex]::Matches($html, '<\s*/?\s*([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>')) {
      if ($tag.Value -match '(?i)\b(?:href|src|action|on[a-z]+)\s*=|url\s*\(|javascript\s*:|data\s*:') { throw 'Unsupported external or active OneNote text markup' }
      if (@('span','b','i','u','s','br','div','p','strong','em') -notcontains $tag.Groups[1].Value) {
        throw 'Unsupported OneNote rich element'
      }
    }
    Plain-Text $html
  })
  $encoded = ConvertTo-Json -InputObject @($texts) -Compress
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($encoded))).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

function Assert-Hierarchy($app, [string]$id, [string]$kind, [string]$path) {
  $doc = Read-Hierarchy $app $id 0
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
$appending = $null -ne $r.PSObject.Properties['sourceSha256']
[string]$sourceHash = ''
$inputPath = Join-Path $root 'Input.one'
$oldPageIds = @()
$fingerprints = @{}
if ($appending) {
  $sourceHash = [string]$r.sourceSha256
  if ($sourceHash -notmatch '^[a-f0-9]{64}$' -or (File-Digest $inputPath) -ne $sourceHash) {
    throw 'Invalid private source OneNote digest'
  }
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
  if ($appending) {
    $inputStream = [IO.File]::OpenRead($inputPath)
    try {
      $copyStream = [IO.FileStream]::new($section, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
      try { $inputStream.CopyTo($copyStream) } finally { $copyStream.Dispose() }
    } finally { $inputStream.Dispose() }
    if ((File-Digest $section) -ne $sourceHash) { throw 'Private copied section hash differs' }
    $app.OpenHierarchy($section, '', [ref]$sectionId, 0)
  } else { $app.OpenHierarchy($section, '', [ref]$sectionId, 3) }
  if ([string]::IsNullOrWhiteSpace($sectionId)) { throw 'Local OneNote section not opened' }
  Assert-Hierarchy $app $sectionId 'Section' $section
  if ($appending) {
    [string]$parent = ''
    $app.GetHierarchyParent($sectionId, [ref]$parent)
    if ($parent -ne $bookId) { throw 'Copied section not owned by private notebook' }
    $oldPageIds = @(Page-Ids $app $sectionId)
    if ($oldPageIds.Count -lt 1 -or $oldPageIds.Count -gt 31) { throw 'Source page count outside supported budget' }
    foreach ($id in $oldPageIds) { $fingerprints[$id] = Read-TextFingerprint $app $id }
  }
  $app.CreateNewPage($sectionId, [ref]$pageId, 1)
  if ($appending) {
    $currentIds = @(Page-Ids $app $sectionId)
    if ($oldPageIds -contains $pageId -or $currentIds -notcontains $pageId -or
        $currentIds.Count -ne ($oldPageIds.Count + 1)) { throw 'New page identity not verified' }
  }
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
  if ($appending) {
    $currentIds = @(Page-Ids $app $sectionId)
    if ($currentIds.Count -ne ($oldPageIds.Count + 1) -or $currentIds[$currentIds.Count - 1] -ne $pageId) { throw 'Unexpected final page count or order' }
    for ($i = 0; $i -lt $oldPageIds.Count; $i++) {
      if ($currentIds[$i] -ne $oldPageIds[$i]) { throw 'Original copied page order changed' }
    }
    foreach ($id in $oldPageIds) {
      if ($currentIds -notcontains $id -or (Read-TextFingerprint $app $id) -ne $fingerprints[$id]) {
        throw 'Original copied page text changed'
      }
    }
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
  $receipt = [ordered]@{ verified=$true; closed=$true; bytes=$file.Length; sha256=$digest }
  if ($appending) {
    if ((File-Digest $inputPath) -ne $sourceHash -or $digest -eq $sourceHash) { throw 'Original private source or edited copy digest differs' }
    $receipt.sourceSha256 = $sourceHash
    $receipt.oldPageCount = $oldPageIds.Count
    $receipt.newPageCount = $currentIds.Count
    $receipt.oldTextPreserved = $true
    $receipt.newTextVerified = $true
  }
  $receipt | ConvertTo-Json -Compress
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

// A long UTF-16/Base64 argument can exceed Windows' 32K command-line limit.
// The short launcher evaluates only the app-owned script bytes it hashes once;
// note text and source identity remain JSON on stdin, never executable input.
const BOOTSTRAP = String.raw`
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$path = [string]$env:PHOENIX_ONENOTE_WORKER_PATH
$expected = [string]$env:PHOENIX_ONENOTE_WORKER_SHA256
if ($path -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFileName($path) -ne 'worker.ps1' -or
    [IO.Path]::GetFileName([IO.Path]::GetDirectoryName($path)) -notlike 'phoenix-onenote-*' -or
    $expected -notmatch '^[a-f0-9]{64}$') { throw 'Invalid private OneNote worker identity' }
$file = Get-Item -LiteralPath $path
$parent = Get-Item -LiteralPath ([IO.Path]::GetDirectoryName($path))
if ($file.PSIsContainer -or $file.Length -lt 1 -or $file.Length -gt 65536 -or
    ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid private OneNote worker file' }
$bytes = [IO.File]::ReadAllBytes($path)
$sha = [Security.Cryptography.SHA256]::Create()
try { $digest = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant() }
finally { $sha.Dispose() }
if ($digest -cne $expected -or $bytes.Length -gt 65536) { throw 'Private OneNote worker digest mismatch' }
& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($bytes)))
`

async function invoke(exe: string, request: { root: string; title: string; body: string; sourceSha256?: string },
  signal: AbortSignal, timeout = 35_000): Promise<string> {
  signal.throwIfAborted()
  const workerPath = join(request.root, 'worker.ps1')
  const workerDigest = createHash('sha256').update(WORKER, 'utf8').digest('hex')
  await writeFile(workerPath, WORKER, { encoding: 'utf8', flag: 'wx', signal })
  const env = { ...process.env, PHOENIX_ONENOTE_WORKER_PATH: workerPath, PHOENIX_ONENOTE_WORKER_SHA256: workerDigest }
  return new Promise((resolve, reject) => {
    const child = execFile(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
      Buffer.from(BOOTSTRAP, 'utf16le').toString('base64')], {
      encoding: 'utf8', windowsHide: true, signal, timeout, env, maxBuffer: 128 * 1024,
    }, (error, stdout) => {
      if (error) reject(new Error('Local OneNote could not create and verify an isolated section. No existing notebook was selected.'))
      else resolve(stdout.trim())
    })
    child.stdin?.on('error', () => { /* The process callback reports execution failure. */ })
    child.stdin?.end(JSON.stringify(request), 'utf8')
  })
}

async function appendLocalSection(exe: string, input: OneNoteAppendInput, signal: AbortSignal): Promise<OneNoteAppendResult> {
  signal.throwIfAborted()
  if (!hasOneNoteSignature(input.data)) throw Error('Invalid native OneNote source signature.')
  const sourceSha256 = createHash('sha256').update(input.data).digest('hex')
  if (sourceSha256 !== input.sourceSha256) throw Error('Native OneNote source digest mismatch.')
  const temp = await realpath(tmpdir())
  const root = await realpath(await mkdtemp(join(temp, 'phoenix-onenote-')))
  if (!within(temp, root)) throw Error('OneNote private folder escaped the local temporary root.')
  const source = join(root, 'Input.one'), path = join(root, 'Notebook', 'Section.one')
  let closed = false
  try {
    await writeFile(source, input.data, { flag: 'wx', signal })
    const sourceStat = await lstat(source)
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || !within(root, await realpath(source))
      || sourceStat.size !== input.data.length || createHash('sha256').update(await readFile(source, { signal })).digest('hex') !== sourceSha256)
      throw Error('Private OneNote source digest or identity changed.')
    signal.throwIfAborted()
    const raw = await invoke(exe, { root, title: input.title, body: input.body, sourceSha256 }, signal, 50_000)
    const receipt: unknown = JSON.parse(raw)
    if (!receipt || typeof receipt !== 'object') throw Error('Invalid native OneNote append receipt.')
    const result = receipt as Record<string, unknown>
    closed = result.closed === true
    const oldPageCount = result.oldPageCount, newPageCount = result.newPageCount
    if (!closed || result.verified !== true || result.sourceSha256 !== sourceSha256 || result.oldTextPreserved !== true
      || result.newTextVerified !== true || typeof oldPageCount !== 'number' || !Number.isSafeInteger(oldPageCount)
      || oldPageCount < 1 || oldPageCount > 31 || newPageCount !== oldPageCount + 1
      || typeof result.sha256 !== 'string' || typeof result.bytes !== 'number' || result.bytes > LIMIT)
      throw Error('Unverified native OneNote append receipt.')
    const original = await lstat(source)
    if (!original.isFile() || original.isSymbolicLink() || !within(root, await realpath(source))
      || original.size !== input.data.length || createHash('sha256').update(await readFile(source, { signal })).digest('hex') !== sourceSha256)
      throw Error('Native OneNote private source digest changed.')
    const file = await lstat(path)
    if (!file.isFile() || file.isSymbolicLink() || !within(root, await realpath(path))
      || file.size !== result.bytes || file.size > LIMIT) throw Error('Native OneNote appended section identity changed.')
    const data = await readFile(path, { signal })
    const sha256 = createHash('sha256').update(data).digest('hex')
    if (!hasOneNoteSignature(data) || sha256 === sourceSha256 || sha256 !== result.sha256 || data.length !== result.bytes)
      throw Error('Native OneNote appended section digest differs from receipt.')
    return { data, sha256, verified: true, sourceSha256, oldPageCount, newPageCount,
      oldTextPreserved: true, newTextVerified: true }
  } finally {
    if (closed && within(temp, root)) {
      try {
        const owned = await lstat(root)
        if (owned.isDirectory() && !owned.isSymbolicLink() && await realpath(root) === root)
          await rm(root, { recursive: true, force: true })
      } catch { /* Never force cleanup of a changed or locked path. */ }
    }
  }
}

/** Only expose a native backend on an installed local Windows Office desktop.
 * @returns The available local backend, or null on unsupported machines.
 */
export function localOneNoteBackend(): OneNoteBackend | null {
  const exe = localPowerShell()
  if (!exe) return null
  return { append: (input, signal) => appendLocalSection(exe, input, signal), async create(input, signal) {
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
