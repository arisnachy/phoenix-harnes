import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { maskLanguageLiterals } from './visible-language.ts'

// The Windows Spell Checking API is part of the installed OS. The declarations
// below are the documented IUnknown ABI, not a redistributable dictionary.
const nativeSource = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Collections.Generic;
[ComImport, Guid("8E018A9D-2415-4677-BF08-794EA61F94BB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISpellFactory {
  IEnumString Languages();
  [return:MarshalAs(UnmanagedType.Bool)] bool IsSupported([MarshalAs(UnmanagedType.LPWStr)] string lang);
  ISpell CheckFactory([MarshalAs(UnmanagedType.LPWStr)] string lang);
}
[ComImport, Guid("B6FD0B71-E2BC-4653-8D05-F197E412770B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISpell {
  [return:MarshalAs(UnmanagedType.LPWStr)] string Language();
  IErrors Check([MarshalAs(UnmanagedType.LPWStr)] string text);
}
[ComImport, Guid("803E3BD4-2828-4410-8290-418D1D73C762"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IErrors {
  [PreserveSig] int Next(out ISpelling error);
}
[ComImport, Guid("B7C82D61-FBE8-4B47-9B27-6C0D2E0DE0A3"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISpelling {
  uint Start();
  uint Length();
  int Action();
}
public static class NativeSpelling {
  public static bool Supported(string lang) { ISpellFactory f=Create();try{return f.IsSupported(lang);}finally{Marshal.ReleaseComObject(f);} }
  public static string[] CheckLang(string lang,string text) { ISpellFactory f=Create(); try {ISpell checker=f.CheckFactory(lang);try{return Check(checker,text);}finally{Marshal.ReleaseComObject(checker);}}finally{Marshal.ReleaseComObject(f);} }
  public static ISpellFactory Create() { return (ISpellFactory)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("7AB36653-1796-484B-BDFA-E74F1DB7C1DC"))); }
  public static string[] Check(ISpell checker,string text) {
    List<string> output=new List<string>();
    IErrors errors=checker.Check(text);
    try { ISpelling error; while(errors.Next(out error)==0 && error!=null) {try {int i=(int)error.Start(),len=(int)error.Length(); if(i>=0&&len>0&&i+len<=text.Length) output.Add(text.Substring(i,len));}finally{Marshal.ReleaseComObject(error);}} }
    finally {Marshal.ReleaseComObject(errors);}
    return output.ToArray();
  }
}
`
const command = [
  "$ErrorActionPreference='Stop'",
  '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
  "Add-Type -TypeDefinition @'\n" + nativeSource + "\n'@ -Language CSharp",
  "$locale='es-DO','es-MX','es-US','es-ES' | Where-Object {[NativeSpelling]::Supported($_)} | Select-Object -First 1",
  'if(!$locale){exit 2}',
  'while($null -ne ($line=[Console]::ReadLine())) {try{$r=$line|ConvertFrom-Json; $words=@([NativeSpelling]::CheckLang($locale,[string]$r.text)); [Console]::WriteLine((@{id=$r.id;words=$words}|ConvertTo-Json -Compress))}catch{[Console]::WriteLine((@{id=$r.id;words=@();error=$true}|ConvertTo-Json -Compress))}}',
].join('\n')

interface PendingRequest {
  resolve(value: string[]): void
  timeout: ReturnType<typeof setTimeout>
}

class NativeSpanishSpeller {
  private child: ChildProcessWithoutNullStreams | undefined
  private sequence = 0
  private pending = new Map<number, PendingRequest>()
  private idle: ReturnType<typeof setTimeout> | undefined
  private unavailableUntil = 0

  private close(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return
    this.child = undefined
    if (this.idle) clearTimeout(this.idle)
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timeout)
      entry.resolve([])
    }
    this.pending.clear()
    child.stdin.destroy()
    child.kill()
  }

  private start(): ChildProcessWithoutNullStreams | undefined {
    if (this.child) return this.child
    if (Date.now() < this.unavailableUntil || process.platform !== 'win32') return undefined
    const root = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows'
    const executable = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const child = spawn(executable, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64'),
    ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = child
    child.unref()
    child.stderr.resume()
    const reader = createInterface({ input: child.stdout })
    reader.on('line', (line) => {
      try {
        const value: unknown = JSON.parse(line)
        if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'number' || !('words' in value)) return
        const entry = this.pending.get(value.id)
        if (!entry) return
        this.pending.delete(value.id)
        clearTimeout(entry.timeout)
        const words = Array.isArray(value.words) ? value.words.filter((word): word is string => typeof word === 'string') : []
        entry.resolve(words)
        this.armIdle(child)
      } catch { /* native diagnostic lines are never public text */ }
    })
    const fail = () => {
      if (this.child !== child) return
      this.unavailableUntil = Date.now() + 60_000
      reader.close()
      this.close(child)
    }
    child.on('error', fail)
    child.on('exit', fail)
    child.stdin.on('error', fail)
    const exit = () => this.close(child)
    process.once('exit', exit)
    child.once('close', () => process.removeListener('exit', exit))
    return child
  }

  private armIdle(child: ChildProcessWithoutNullStreams): void {
    if (this.idle) clearTimeout(this.idle)
    if (this.pending.size) return
    this.idle = setTimeout(() => this.close(child), 20_000)
    this.idle.unref()
  }

  async check(text: string): Promise<string[]> {
    if (!text.trim() || text.length > 100_000 || this.pending.size >= 32) return []
    const child = this.start()
    if (!child) return []
    if (this.idle) clearTimeout(this.idle)
    const id = ++this.sequence
    return await new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.unavailableUntil = Date.now() + 60_000
        this.close(child)
      }, 8_000)
      timeout.unref()
      this.pending.set(id, { resolve, timeout })
      child.stdin.write(JSON.stringify({ id, text }) + '\n')
    })
  }
}

const native = new NativeSpanishSpeller()

/**
 * Native dictionary results are candidates, not automatic replacements.
 * Context and user-supplied vocabulary preserve names, code, regionalisms,
 * exact doses, and errors quoted in a diagnosis.
 */
export async function spanishLexicalCandidates(text: string, human: string): Promise<string[]> {
  const prose = maskLanguageLiterals(text, human)
  const unknown = new Set((await native.check(prose)).map(word => word.normalize('NFC').toLowerCase()))
  const introduced = [...human.matchAll(/(?:nombre|se llama|llamado|llamada|término|marca|medicamento)\s*[:=]?\s*([\p{L}\p{M}]+)/giu)]
    .map(match => match[1] ?? '')
  const known = new Set(introduced.map(word => word.normalize('NFC').toLowerCase()))
  const candidates = new Set<string>()
  for (const token of prose.matchAll(/(?<![\p{L}\p{M}\d_-])\p{Ll}[\p{Ll}\p{M}]{3,}(?![\p{L}\p{M}\d_-])/gu)) {
    const word = token[0].normalize('NFC')
    if (known.has(word) || !unknown.has(word)) continue
    const at = token.index ?? 0
    const before = text.slice(Math.max(0, at - 30), at)
    const after = text.slice(at + token[0].length, at + token[0].length + 40)
    if (/[\d_./]$/u.test(before) || /^[\d_./]/u.test(after)) continue
    if (/(?:medicamento|fármaco|principio activo|se llama|denominado|marca|producto)\s*[:=]?\s*$/iu.test(before)) continue
    if (/^\s+\d+(?:[.,]\d+)?\s*(?:mg|mcg|µg|g|ml|mL|UI)\b/iu.test(after)) continue
    if (/\b(?:dosis|tratamiento|medicamento|fármaco|prescripción|paciente|diagnóstico)\b/iu.test(prose)) continue
    candidates.add(word)
  }
  return [...candidates]
}
