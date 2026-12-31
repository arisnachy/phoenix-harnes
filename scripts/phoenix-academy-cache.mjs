import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const academy = 'phoenix-qwen4-35b-a3b-swift-academy-185'
const qualified = '3dd0b9c48291ba9fd32b6aaedaba0f657edf679b464247690ce08302603245e3'
const options = ['--prompt-cache-spread', '--prompt-cache-tail', '--conversation-cache-min-tokens', '1024', '--prompt-cache-every', '8192']

/** Restrict the recipe to the measured Q4 Lite shape, with no user cache overrides. */
export function academyCachePlan(profile) {
  const args = profile?.args
  if (profile?.model_name !== academy || profile.arch !== 'qwen4exp_q4_lite'
    || profile.exe !== 'component:strata-q4-lite' || profile.quantization !== 'IQ3_XXS'
    || profile.host !== '127.0.0.1' || profile.api_key || profile.gpu !== 0
    || profile.qwen4_mtp_mode !== 'on' || profile.qwen4_mtp_spec !== 3
    || profile.user_args !== undefined || profile.env !== undefined
    || !Array.isArray(args) || !args.every(arg => typeof arg === 'string')
    || JSON.stringify(args) !== JSON.stringify(profile.args_written)
    || args.some(arg => /^--(?:prompt-cache|conversation-cache)/u.test(arg))) return
  const expected = [
    '--pack', null, '--native', null, '--native-dense-gguf', null, '--ple-gguf', null,
    '--expert-profile', null, '--expert-cache', 'auto', '--prefill', '4096',
    '--vram-reserve-mib', '1536', '--kv', 'int8', '--vision', '--spec', '2',
    '--max-context', '262144', '--kv-resident', '4096',
  ]
  if (args.length !== expected.length || expected.some((v,i) => v === null ? !args[i] : args[i] !== v)) return
  return { ...profile, args: [...args, ...options], args_written: [...args, ...options],
    env: { STRATA_PREFILL_LAYER_MAJOR: '0' } }
}

/** Migrate only the byte-exact legacy profile automatically. A backup doubles as a rollback marker. */
export function installAcademyCache(root, explicit = false) {
  const file = join(root, 'install', 'strata-' + academy + '.json')
  const backup = file + '.before-prefix-cache.bak'
  if (!existsSync(file) || existsSync(backup)) return false
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > 1048576 || stat.nlink !== 1) return false
  const original = readFileSync(file)
  if (!explicit && createHash('sha256').update(original).digest('hex') !== qualified) return false
  const control = JSON.parse(readFileSync(join(root,'components','control','active.json'),'utf8'))
  if (control.folder !== '0.1.94' || control.version !== '0.1.94'
    || !existsSync(join(root,'components','shapes','q4_lite','engine','0.1.94-windows-x86_64-cuda-cuda13','strata.exe'))) return false
  const next = academyCachePlan(JSON.parse(original.toString('utf8')))
  if (!next) return false
  const temp = file + '.' + randomUUID() + '.tmp'
  writeFileSync(temp, JSON.stringify(next, null, 2), { flag:'wx', mode:0o600 })
  try {
    writeFileSync(backup, original, { flag:'wx', mode:0o600 })
    if (!original.equals(readFileSync(file))) return false
    renameSync(temp, file)
    return true
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  && process.argv[2] === '--apply' && process.platform === 'win32' && process.env.LOCALAPPDATA) {
  console.log(installAcademyCache(join(process.env.LOCALAPPDATA,'Strata'), true) ? 'Applied' : 'Unchanged')
}
