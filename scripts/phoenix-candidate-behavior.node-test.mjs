import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('./phoenix-auto-update.mjs', import.meta.url), 'utf8')
const body = source.slice(source.indexOf('function checkCandidateBehavior('), source.indexOf('function stageCandidate('))
function exercise(fail, modes, mode = 'client') {
  const check = runInNewContext(body + '\ncheckCandidateBehavior', {
    join,
    existsSync: () => fail !== 'missing',
    buildAndSmoke(stage, label, plan, phase) {
      assert.equal(stage, 'inactive')
      modes.push(plan.mode)
      phase(fail === 'dependencies' ? fail : 'build')
      if (fail === 'dependencies' || fail === 'always' || (fail === 'incremental' && plan.mode === 'client')) throw Error(fail)
    },
    corepack(stage, args) {
      assert.equal(stage, 'inactive')
      assert.ok(args.includes('vitest'))
      modes.push('regression')
      if (fail === 'regression') throw Error(fail)
    },
  })
  check('inactive', 'candidate', { mode }, () => {})
}
test('one bounded repair followed by behavioral verification', () => {
  const modes = []
  exercise('incremental', modes)
  assert.deepEqual(modes, ['client', 'full', 'regression'])
})
for (const fail of ['missing', 'regression', 'dependencies', 'always']) {
  test('never promote a failed candidate: ' + fail, () => {
    const modes = []
    assert.throws(() => exercise(fail, modes), new RegExp(fail === 'missing' ? 'Missing candidate' : fail))
    assert.equal(modes.includes('full'), fail === 'always')
  })
}
