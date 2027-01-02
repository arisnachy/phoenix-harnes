import test from 'node:test'
import assert from 'node:assert/strict'
import * as awareness from '../src/environment-awareness.ts'
import * as system from '../../tool-living/src/system-proprioception.ts'

void test('routes compatibility against the actual Host, not conversational memory', () => {
  for (const text of ['¿Esta memoria le sirve a mi PC?', '¿Puedo poner estas memorias en mi Bestia?', '¿Esta tarjeta gráfica es compatible con mi placa madre?', 'Will this RAM work in my computer?', '¿Qué BIOS tiene mi equipo?']) {
    assert.deepEqual(awareness.environmentStartingTools(text), ['system_hardware_inspect'], text)
  }
  for (const text of ['Recuerda nuestra conversación', 'memoria de conversación', 'Explícame qué es la memoria', 'Hola, ¿cómo estás?', '¿Qué es una GPU?']) assert.deepEqual(awareness.environmentStartingTools(text), [], text)
})
void test('routes reality context explicitly without guessing location or scanning local network', () => {
  assert.deepEqual(awareness.environmentStartingTools('¿En qué ciudad me encuentro ahora?'), ['phoenix_reality_now'])
  assert.deepEqual(awareness.environmentStartingTools('¿Desde qué dispositivo te escribo?'), ['phoenix_reality_now'])
  assert.deepEqual(awareness.environmentStartingTools('¿No busques mi ubicación?'), [])
  assert.deepEqual(awareness.environmentStartingTools('¿Qué dispositivos hay en mi red?'), [])
})
void test('normalizes detailed hardware, ignores identifiers, preserves unknown channel and provenance', () => {
  const profile = system.normalizeWindowsHardware({
    system:{ Manufacturer:'HP', Model:'Z4 G4', Name:'PRIVATE_HOST' },
    board:{ Manufacturer:'HP', Product:'81C5', SerialNumber:'PRIVATE_SERIAL' },
    bios:{ SMBIOSBIOSVersion:'P61 v03.00', SerialNumber:'PRIVATE_BIOS' },
    arrays:[{ MemoryDevices:8, MaxCapacityEx:268435456, Use:3 }],
    modules:[{ Capacity:17179869184, SMBIOSMemoryType:26, FormFactor:8, Speed:2666, ConfiguredClockSpeed:2133, Manufacturer:'Vendor', PartNumber:'DDR4-16G', DeviceLocator:'DIMM1', SerialNumber:'PRIVATE_DIMM' }],
  }, 1000)
  assert.equal(profile.source, 'windows-cim')
  assert.equal(profile.observedAt, 1000)
  assert.equal(profile.scope, 'current-host')
  assert.equal(profile.authority, 'observed-read-only')
  assert.equal(profile.data.system.model, 'Z4 G4')
  assert.equal(profile.data.board.product, '81C5')
  assert.equal(profile.data.memory.reportedSlots, 8)
  assert.equal(profile.data.memory.usedSlots, 1)
  assert.equal(profile.data.memory.availableSlots, 7)
  const module=profile.data.memory.modules[0]
  assert.ok(module)
  assert.equal(module.configuredClockSpeedMHz,2133)
  assert.equal(module.reportedSpeed,2666)
  assert.equal(module.type,'DDR4')
  assert.equal(module.channel,null)
  assert.equal(profile.data.memory.firmwareMaxBytes,274877906944)
  assert.equal(profile.data.memory.oemMaxBytes,null)
  assert.doesNotMatch(JSON.stringify(profile),/PRIVATE_/)
})
void test('partial or conflicting inventory never claims empty slots or maximum', () => {
  const result=system.normalizeWindowsHardware({ arrays:[{ MemoryDevices:1, Use:3 }], modules:[{ Capacity:4 }, { Capacity:4 }] },1000)
  assert.equal(result.data.memory.availableSlots,null)
  assert.equal(result.data.memory.firmwareMaxBytes,null)
  assert.equal(result.data.memory.oemMaxBytes,null)
  const partial=system.normalizeWindowsHardware({},1000)
  assert.equal(partial.data.memory.usedSlots,null)
})
void test('non-Windows cannot attribute server hardware to client and avoids probe', async () => {
  let calls=0
  const result=await system.inspectHardwareEnvironment({ platform:'linux',run:async()=>{calls++;return '{}'} })
  assert.equal(calls,0); assert.equal(result.status,'unknown'); assert.equal(result.scope,'current-host')
})


void test('bounded Windows probe requests allowlisted fields and preserves unknown on errors', async () => {
  let calls=0
  const result=await system.inspectHardwareEnvironment({
    platform:'win32',now:()=>12000,
    run: async(command,args)=>{
      calls++
      assert.match(command,/powershell\.exe$/i)
      const script=Buffer.from(args[args.length-1]!, 'base64').toString('utf16le')
      assert.match(script,/Win32_PhysicalMemory/)
      assert.doesNotMatch(script,/SerialNumber|ComputerName|UserName|Get-Net|Invoke-WebRequest/)
      return JSON.stringify({ system:{ Model:'Example' } })
    },
  })
  assert.equal(calls,1)
  assert.equal(result.status,'partial')
  assert.equal(result.expiresAt,42000)
  const invalid=await system.inspectHardwareEnvironment({ platform:'win32',run:async()=>'{bad json' })
  assert.equal(invalid.status,'unknown')
})
void test('legacy maximum is not interpreted using an ambiguous unit', () => {
  const result=system.normalizeWindowsHardware({ arrays:[{ Use:3, MemoryDevices:4, MaxCapacity:32768 }] },1000)
  assert.equal(result.data.memory.firmwareMaxBytes,null)
})

void test('natural hardware questions are universal but explicit no-probe instructions win', () => {
  for (const text of ['¿Qué RAM tengo?', '¿Cuánta memoria instalada tiene la Bestia?', 'Inspect the current host CPU', 'What GPU do I have?', '查看本机的内存', 'No busques en Internet, dime qué RAM tengo', 'Without searching the web, inspect my computer RAM']) {
    assert.deepEqual(awareness.environmentStartingTools(text), ['system_hardware_inspect'], text)
  }
  for (const text of ['Sin inspeccionar mi PC, dime qué RAM se usa normalmente', 'No me revises la computadora, ¿qué RAM tiene mi PC?', 'Without inspecting my computer, explain RAM', '不要检查本机的内存']) {
    assert.deepEqual(awareness.environmentStartingTools(text), [], text)
  }
})
void test('invalid or duplicate locations and incomplete arrays cannot certify slot or installed totals', () => {
  const array={ Use:3,MemoryDevices:8,MaxCapacityEx:268435456 }
  const module={ Capacity:17179869184,DeviceLocator:'DIMM1',Manufacturer:'Vendor',PartNumber:'DDR4' }
  for(const raw of [
    { arrays:[array],modules:[module,{ ...module,DeviceLocator:' dimm1 ' }] },
    { arrays:[array],modules:[{ ...module,DeviceLocator:null }] },
    { arrays:[array],modules:[{ ...module,DeviceLocator:'Unknown' }] },
    { arrays:[array],modules:[{ ...module,Capacity:0 }] },
    { arrays:[array,{ ...array,Use:null }],modules:[module] },
    { arrays:[array,array],modules:[module] },
    { arrays:[{ ...array,MemoryDevices:0 }],modules:[module] },
    { arrays:[{ ...array,MemoryDevices:1 }],modules:[module,{ ...module,DeviceLocator:'DIMM2' }] },
  ]) {
    const memory=system.normalizeWindowsHardware(raw,1000).data.memory
    assert.equal(memory.usedSlots,null);assert.equal(memory.availableSlots,null);assert.equal(memory.installedBytes,null)
  }
})
void test('speed values carry only the unit actually documented by CIM',()=>{
  const module=system.normalizeWindowsHardware({ modules:[{ Capacity:4,DeviceLocator:'DIMM1',Speed:2666,ConfiguredClockSpeed:2133 }] },1000).data.memory.modules[0]!
  assert.equal(module.reportedSpeed,2666)
  assert.equal(module.configuredClockSpeedMHz,2133)
  assert.equal(Object.hasOwn(module,'ratedMHz'),false)
})
void test('hardware cache is monotonic and expired/rollback observations cannot revive',()=>{
  const fresh=system.normalizeWindowsHardware({ system:{ Model:'fixture' } },1000)
  const cache=new system.HardwareObservationCache()
  cache.set(fresh,100);assert.equal(cache.get(1000,100),fresh)
  assert.equal(cache.get(1000,30100),undefined);assert.equal(cache.get(1001,101),undefined)
  cache.set(fresh,100);assert.equal(cache.get(999,101),undefined);assert.equal(cache.get(1001,102),undefined)
  cache.set(fresh,100);assert.equal(cache.get(31000,101),undefined);assert.equal(cache.get(1001,102),undefined)
})
