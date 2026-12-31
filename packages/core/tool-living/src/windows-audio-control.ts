/** Default render-endpoint state and explicitly approved mute control. No capture or arbitrary shell. */
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import process from 'node:process'

type Request = { action: 'inspect' } | { action: 'mute' | 'unmute'; expectedEndpoint: string }
type Probe = (request: Request) => Promise<unknown>
type Approval = (details: { target: string; effect: string }) => Promise<boolean>
interface Observation {
  endpoint: string
  name: string
  muted: boolean
  volume: number
  peak: number
  signalSamples: number
  sampleCount: number
  volumeBefore?: number
  applied?: boolean
  verified?: boolean
}
interface Receipt {
  status: 'completed' | 'denied' | 'unavailable' | 'unknown-outcome'
  target?: string
  reason?: string
  muted?: boolean
  volumePercent?: number
  signalObserved?: boolean
  playing?: boolean
  sampleCount?: number
  peak?: number
  changed?: boolean
  endpointName?: string
}
// Two fixed Windows CoreAudio interfaces: endpoint meter and mute, never the microphone.
const CORE_AUDIO = [
  'using System;',
  'using System.Runtime.InteropServices;',
  'using System.Threading;',
  '[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IMMDeviceEnumerator {',
  ' [PreserveSig] int EnumAudioEndpoints(int flow, int state, out IntPtr devices);',
  ' [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);',
  '}',
  '[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IMMDevice {',
  ' [PreserveSig] int Activate(ref Guid iid, int clsctx, IntPtr activation, [MarshalAs(UnmanagedType.IUnknown)] out object o);',
  ' [PreserveSig] int OpenPropertyStore(int access, out IntPtr store);',
  ' [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);',
  ' [PreserveSig] int GetState(out int state);',
  '}',
  '[ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IAudioMeterInformation {',
  ' [PreserveSig] int GetPeakValue(out float value);',
  '}',
  '[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IAudioEndpointVolume {',
  ' [PreserveSig] int RegisterControlChangeNotify(IntPtr obj);',
  ' [PreserveSig] int UnregisterControlChangeNotify(IntPtr obj);',
  ' [PreserveSig] int GetChannelCount(out int count);',
  ' [PreserveSig] int SetMasterVolumeLevel(float level, ref Guid ctx);',
  ' [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid ctx);',
  ' [PreserveSig] int GetMasterVolumeLevel(out float level);',
  ' [PreserveSig] int GetMasterVolumeLevelScalar(out float level);',
  ' [PreserveSig] int SetChannelVolumeLevel(int channel,float level,ref Guid ctx);',
  ' [PreserveSig] int SetChannelVolumeLevelScalar(int channel,float level,ref Guid ctx);',
  ' [PreserveSig] int GetChannelVolumeLevel(int channel,out float level);',
  ' [PreserveSig] int GetChannelVolumeLevelScalar(int channel,out float level);',
  ' [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);',
  ' [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);',
  '}',
  'public class PhoenixAudioResult {',
  ' public string status="ok", endpoint, name;',
  ' public bool muted, applied, verified;',
  ' public float volume, volumeBefore, peak;',
  ' public int signalSamples, sampleCount;',
  '}',
  'public class PhoenixAudioProbe {',
  ' public static PhoenixAudioResult Run(string action, string expected) {',
  '  var result=new PhoenixAudioResult();',
  '  if(action!="inspect" && action!="mute" && action!="unmute") throw new ArgumentException("Unknown operation");',
  '  var e=(IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));',
  '  IMMDevice d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0,1,out d));',
  '  Marshal.ThrowExceptionForHR(d.GetId(out result.endpoint));',
  '  if(action!="inspect" && !String.Equals(result.endpoint,expected,StringComparison.Ordinal)) {',
  '   result.status="target-changed"; return result;',
  '  }',
  '  Guid vId=typeof(IAudioEndpointVolume).GUID; object vObj;',
  '  Marshal.ThrowExceptionForHR(d.Activate(ref vId,23,IntPtr.Zero,out vObj));',
  '  var v=(IAudioEndpointVolume)vObj;',
  '  Marshal.ThrowExceptionForHR(v.GetMute(out result.muted));',
  '  Marshal.ThrowExceptionForHR(v.GetMasterVolumeLevelScalar(out result.volume));',
  '  result.volumeBefore=result.volume;',
  '  if(action=="inspect") {',
  '   Guid mId=typeof(IAudioMeterInformation).GUID; object mObj;',
  '   Marshal.ThrowExceptionForHR(d.Activate(ref mId,23,IntPtr.Zero,out mObj));',
  '   var m=(IAudioMeterInformation)mObj;',
  '   for(int i=0;i<12;i++) {',
  '    float p; Marshal.ThrowExceptionForHR(m.GetPeakValue(out p)); result.peak=Math.Max(result.peak,p);',
  '    if(p>0.0001f) result.signalSamples++; result.sampleCount++; Thread.Sleep(60);',
  '   }',
  '   return result;',
  '  }',
  '  bool desired=action=="mute"; Guid change=Guid.Empty;',
  '  IMMDevice current; string currentId;',
  '  Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0,1,out current));',
  '  Marshal.ThrowExceptionForHR(current.GetId(out currentId));',
  '  if(!String.Equals(currentId,expected,StringComparison.Ordinal)) { result.status="target-changed"; return result; }',
  '  if(result.muted!=desired) { Marshal.ThrowExceptionForHR(v.SetMute(desired,ref change)); result.applied=true; }',
  '  Marshal.ThrowExceptionForHR(v.GetMute(out result.muted));',
  '  Marshal.ThrowExceptionForHR(v.GetMasterVolumeLevelScalar(out result.volume));',
  '  Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0,1,out current));',
  '  Marshal.ThrowExceptionForHR(current.GetId(out currentId));',
  '  result.verified=String.Equals(currentId,expected,StringComparison.Ordinal)',
  '   && result.muted==desired && Math.Abs(result.volume-result.volumeBefore)<0.0001f;',
  '  return result;',
  ' }',
  '}',
].join('\n')

function windowsAudioProbe(request: Request): Promise<unknown> {
  const expected = request.action === 'inspect' ? '' : request.expectedEndpoint
  const encoded = Buffer.from(expected, 'utf8').toString('base64')
  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -TypeDefinition @'",
    CORE_AUDIO,
    "'@",
    "$expected=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + encoded + "'))",
    "$r=[PhoenixAudioProbe]::Run('" + request.action + "',$expected)",
    "if($r.endpoint -and $r.status -eq 'ok'){",
    " $r.name=Get-PnpDevice -Class AudioEndpoint -ErrorAction SilentlyContinue | Where-Object {$_.InstanceId -like ('*'+$r.endpoint)} |",
    ' Select-Object -First 1 -ExpandProperty FriendlyName',
    '}',
    '$r | ConvertTo-Json -Compress',
  ].join('\n')
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { encoding: 'utf8', windowsHide: true, shell: false, timeout: 12_000, maxBuffer: 16_384 }, (error, stdout) => {
        if (error) { resolve(null); return }
        try { resolve(JSON.parse(stdout.trim().replace(/^\uFEFF/u, ''))) } catch { resolve(null) }
      })
  })
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function unit(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 }
function count(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 25 }

function parse(value: unknown): Observation | undefined {
  const r = record(value)
  if (!r || r.status !== 'ok' || typeof r.endpoint !== 'string' || r.endpoint.length < 1 || r.endpoint.length > 512
    || /[\u0000-\u001f\u007f]/u.test(r.endpoint) || typeof r.muted !== 'boolean' || !unit(r.volume) || !unit(r.peak)
    || !count(r.sampleCount) || !count(r.signalSamples) || r.signalSamples > r.sampleCount) return undefined
  return { endpoint: r.endpoint, name: typeof r.name === 'string' ? r.name.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 100) : 'Default audio output',
    muted: r.muted, volume: r.volume, peak: r.peak, sampleCount: r.sampleCount, signalSamples: r.signalSamples,
    ...(unit(r.volumeBefore) ? { volumeBefore: r.volumeBefore } : {}),
    ...(typeof r.applied === 'boolean' ? { applied: r.applied } : {}),
    ...(typeof r.verified === 'boolean' ? { verified: r.verified } : {}),
  }
}

/** Exact endpoint identities are process-local opaque tokens, never host identifiers disclosed to the model. */
export class WindowsAudioControl {
  private readonly salt = randomBytes(32)
  constructor(private readonly probe: Probe = windowsAudioProbe, private readonly platform: string = process.platform) {}

  private target(endpoint: string): string {
    return createHash('sha256').update(this.salt).update(endpoint).digest('hex').slice(0, 24)
  }

  private async read(): Promise<Observation | undefined> {
    try { const value = parse(await this.probe({ action: 'inspect' })); return value?.sampleCount === 12 ? value : undefined } catch { return undefined }
  }

  private present(value: Observation): Receipt {
    const signalObserved = value.signalSamples > 0
    return { status: 'completed', target: this.target(value.endpoint), endpointName: value.name, muted: value.muted,
      volumePercent: Math.round(value.volume * 100), ...(value.sampleCount > 0 ? {
        peak: value.peak, sampleCount: value.sampleCount, signalObserved, playing: signalObserved && !value.muted && value.volume > 0,
      } : {}) }
  }

  /** Inspect the current verified default output endpoint without changing its settings.
   * @returns A bounded status receipt or an explicit unavailable reason.
   */
  async status(): Promise<Receipt> {
    if (this.platform !== 'win32') return { status: 'unavailable', reason: 'PLATFORM_ADAPTER_NOT_AVAILABLE' }
    const value = await this.read()
    return value ? this.present(value) : { status: 'unavailable', reason: 'DEFAULT_OUTPUT_NOT_VERIFIED' }
  }

  /** Set mute only on the exact revalidated endpoint after interactive approval; preserve volume.
   * @param target - Opaque verified current endpoint identifier.
   * @param muted - Requested mute state.
   * @param approve - Approval callback for the specific action.
   * @param signal - Optional cancellation signal.
   * @returns The verified post-action receipt or explicit denial/unavailability.
   */
  async setMute(target: string, muted: boolean, approve: Approval, signal?: AbortSignal): Promise<Receipt> {
    if (!/^[a-f0-9]{24}$/u.test(target) || signal?.aborted) return { status: 'denied', reason: 'CURRENT_TARGET_REQUIRED' }
    if (this.platform !== 'win32') return { status: 'unavailable', reason: 'PLATFORM_ADAPTER_NOT_AVAILABLE' }
    const before = await this.read()
    if (!before || this.target(before.endpoint) !== target || signal?.aborted) return { status: 'denied', reason: 'TARGET_CHANGED' }
    if (before.muted === muted) return { ...this.present(before), changed: false }
    let allowed = false
    try {
      allowed = await approve({ target: before.name, effect: (muted ? 'Mute' : 'Unmute') + ' only the current default speaker; preserve its volume.' })
    } catch { /* fail closed */ }
    if (!allowed || signal?.aborted) return { status: 'denied', reason: 'HUMAN_APPROVAL_NOT_GIVEN' }
    // The fixed native API validates the same endpoint again inside the mutation.
    let raw: unknown
    try { raw = await this.probe({ action: muted ? 'mute' : 'unmute', expectedEndpoint: before.endpoint }) } catch { raw = null }
    if (record(raw)?.status === 'target-changed') return { status: 'denied', reason: 'TARGET_CHANGED' }
    const after = parse(raw)
    if (!after || after.endpoint !== before.endpoint || after.muted !== muted || after.verified !== true
      || after.volumeBefore === undefined || Math.abs(after.volume - after.volumeBefore) > 0.0001 || typeof after.applied !== 'boolean') {
      return { status: 'unknown-outcome', reason: 'READBACK_NOT_VERIFIED', target }
    }
    return { ...this.present(after), changed: after.applied }
  }
}
