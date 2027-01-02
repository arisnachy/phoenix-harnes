import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const source = readFileSync(new URL('../src/computer.ts', import.meta.url), 'utf8')
test('scoped click passes the original selector into the driver instead of relying on an earlier guard', () => {
  assert.match(source, /'click'\s*\{\s*\[PhoenixDesktop\]::Click\([^\r\n]+, 1, \$target\)/u)
  assert.match(source, /'double_click'\s*\{\s*\[PhoenixDesktop\]::Click\([^\r\n]+, 2, \$target\)/u)
})
test('scoped click verifies target owner and hit-test, plus real cursor coordinates before down', () => {
  assert.match(source, /private static void GuardClickPoint\(IntPtr expected, uint owner, int x, int y, bool requireCursor\)/u)
  const guard = source.match(/private static void GuardClickPoint\([\s\S]*?\n  \}/u)?.[0] ?? ''
  for (const name of ['IsWindow', 'IsWindowVisible', 'IsIconic', 'CaptureOwner', 'GetForegroundWindow', 'OwnsPoint', 'GetCursorPos']) {
    assert.ok(guard.includes(name), name)
  }
  assert.match(guard, /point\.X != x \|\| point\.Y != y/u)
  const click = source.match(/public static void Click\([\s\S]*?\n  \}/u)?.[0] ?? ''
  assert.match(click, /GuardTarget\(selector\)/u)
  assert.match(click, /ClickSequence\.Run\(count,[\s\S]*?GuardClickPoint\(expected, owner, x, y, false\),[\s\S]*?Move\(x, y\),[\s\S]*?GuardClickPoint\(expected, owner, x, y, true\),[\s\S]*?ButtonDown\(button\),[\s\S]*?ButtonUp\(button\)/u)
})

test('compiled C# ClickSequence denies stale ownership and releases an uncertain button without native input', { skip: process.platform !== 'win32' }, () => {
  const native = source.match(/\$source = @"\r?\n([\s\S]*?)\r?\n"@/u)?.[1]
  assert.ok(native, 'fixed native driver source')
  // This fixture is compiled in the same assembly as the actual native class.
  // ALL callbacks are in-memory recorders; no PhoenixDesktop method is called.
  const fixture = String.raw`
public static class ClickSequenceFixture {
  static string Run(int count, string failAt) {
    var trace = new List<string>();
    int guards = 0;
    Action<string> step = s => {
      trace.Add(s);
      if (s == failAt) throw new InvalidOperationException(s);
    };
    try {
      ClickSequence.Run(count, () => step("beforeMove"), () => step("move"),
        () => step("guard" + (++guards).ToString()), () => step("down"),
        () => step("up"), ms => step("pause" + ms.ToString()));
      return "ok:" + String.Join(",", trace);
    } catch (InvalidOperationException ex) {
      return (ex.Message.Contains("partially dispatched or uncertain") ? "unknown-no-retry:" : "denied:")
        + String.Join(",", trace);
    }
  }
  static void Check(string got, string expected) {
    if (got != expected) throw new Exception("fixture mismatch: " + got + " != " + expected);
  }
  public static string Verify() {
    Check(Run(1, ""), "ok:beforeMove,move,guard1,down,pause35,up");
    Check(Run(2, ""), "ok:beforeMove,move,guard1,down,pause35,up,pause70,guard2,down,pause35,up");
    Check(Run(2, "beforeMove"), "denied:beforeMove");
    Check(Run(2, "move"), "denied:beforeMove,move");
    Check(Run(2, "guard1"), "denied:beforeMove,move,guard1");
    Check(Run(2, "guard2"), "unknown-no-retry:beforeMove,move,guard1,down,pause35,up,pause70,guard2");
    Check(Run(2, "down"), "unknown-no-retry:beforeMove,move,guard1,down,up");
    Check(Run(2, "pause35"), "unknown-no-retry:beforeMove,move,guard1,down,pause35,up");
    Check(Run(2, "up"), "unknown-no-retry:beforeMove,move,guard1,down,pause35,up");
    return "9 compiled fixture scenarios passed; no native input";
  }
}
`
  const script = "$ErrorActionPreference = 'Stop'\n$source = @'\n" + native + '\n' + fixture
    + "\n'@\nAdd-Type -TypeDefinition $source -Language CSharp\n[ClickSequenceFixture]::Verify()"
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    '& ([scriptblock]::Create([Console]::In.ReadToEnd()))'], {
    input: script, encoding: 'utf8', windowsHide: true, timeout: 15000,
  })
  assert.equal(result.status, 0, result.stderr || String(result.error ?? ''))
  assert.match(result.stdout, /9 compiled fixture scenarios passed; no native input/u)
})
