import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { compareSuite } from './chat-stream-performance-report.mjs'

const sha = character => character.repeat(64)
const measurements = {
  stock: { enterToComposer: 25, enterToUser: 50, enterToFirstText: 120, longestGap: 16 },
  reference: { enterToComposer: 65, enterToUser: 100, enterToFirstText: 180, longestGap: 25 },
  candidate: { enterToComposer: 60, enterToUser: 105, enterToFirstText: 188, longestGap: 30 },
}

function fixture({ samplesPerRun = 11, includeCandidate = true, reference = sha('1') } = {}) {
  const roles = includeCandidate ? ['stock', 'reference', 'candidate'] : ['stock', 'reference']
  const order = [...roles, ...roles.toReversed()]
  const records = new Map()
  const runs = order.map((role, runIndex) => {
    const file = role + '-' + runIndex + '.json'
    const stock = role === 'stock'
    const archiveSha256 = stock ? null : (role === 'reference' ? reference : sha('2'))
    records.set(file, {
      schema: 1, focus: 'chat-stream-performance',
      mode: stock ? 'baseline' : 'candidate', theme: stock ? 'nous' : 'codex-workspace', archiveSha256,
      pluginHash: stock ? null : sha(role === 'reference' ? '3' : '4'),
      backendSha256: stock ? null : sha(role === 'reference' ? '5' : '6'),
      desktop: '0.23.1+2062', electron: '44.9.3', desktopHostSha256: sha('7'),
      desktopRendererSha256: sha('c'), fixtureSha256: sha('8'),
      viewport: { width: 1440, height: 920, scale: 1, focused: true }, gpu: 'enabled',
      reading: { shiftPx: 0.5, jumpedToEnd: true },
      samples: Array.from({ length: samplesPerRun }, (_, index) => ({
        ordinal: String(index + 1).padStart(2, '0'),
        mountedPriorTurns: 4, gapsOver50: 0, streamIntervals: 5,
        behavior: { endMarkerVisible: true, atEnd: true, following: true, distancePx: 0, settledAtEnd: true },
        ms: index === 0 ? { enterToComposer: 77, enterToUser: 800, enterToFirstText: 1200, longestGap: 65 } : { ...measurements[role] },
      })),
    })
    return { role, file, archiveSha256 }
  })
  const suite = {
    schema: 1, samplesPerRun, electronSha256: sha('e'),
    runtime: { runtime_id: '9'.repeat(32), manifest_sha256: sha('a'), tree_sha256: sha('b') },
    runs,
  }
  return {
    suite, records,
    run(index) { return records.get(runs[index].file) },
    compare() { return compareSuite(suite, file => records.get(file)) },
  }
}

function setWarmMetric(run, metric, value) {
  for (const sample of run.samples.slice(1)) sample.ms[metric] = value
}

test('recalculates the median and p95 from both orders and keeps cold runs separate', () => {
  const data = fixture({ includeCandidate: false })
  for (const [index, run] of [data.run(0), data.run(3)].entries()) {
    for (const [sampleIndex, sample] of run.samples.slice(1).entries()) {
      sample.ms.enterToUser = index * 10 + sampleIndex + 1
    }
    run.summary = { enterToUser: 0 }
  }
  const report = data.compare()

  assert.equal(report.status, 'baseline-recorded')
  assert.equal(report.warmSamplesPerMode, 20)
  assert.deepEqual(report.modes.stock.warm.enterToUser, { median: 10.5, p95: 19 })
  assert.equal(report.modes.stock.forward.cold.ms.enterToUser, 800)
  assert.equal(report.modes.stock.reverse.cold.ms.enterToFirstText, 1200)
  assert.deepEqual(report.modes.stock.forward.reading, { shiftPx: 0.5, jumpedToEnd: true })
  assert.equal(report.modes.reference.versusStock.enterToUser.median.deltaMs, 89.5)
  assert.equal(report.candidateVsReference, null)
  assert.deepEqual(report.timing, { diagnostic: false, reasons: [] })
})

test('applies the greater absolute or relative allowance against the pinned reference', () => {
  const data = fixture()
  for (const index of [1, 4]) {
    setWarmMetric(data.run(index), 'enterToUser', 120)
    setWarmMetric(data.run(index), 'enterToFirstText', 400)
    setWarmMetric(data.run(index), 'longestGap', 30)
  }
  for (const index of [2, 3]) {
    setWarmMetric(data.run(index), 'enterToUser', 137)
    setWarmMetric(data.run(index), 'enterToFirstText', 440)
    setWarmMetric(data.run(index), 'longestGap', 47)
    data.run(index).samples.at(-1).ms.longestGap = 62
  }
  const report = data.compare()

  assert.equal(report.status, 'pass')
  assert.equal(report.candidateVsReference.overall.enterToUser.median.allowanceMs, 17)
  assert.equal(report.candidateVsReference.overall.enterToFirstText.p95.allowanceMs, 40)
  assert.equal(report.candidateVsReference.overall.longestGap.p95.allowanceMs, 32)
  assert.equal(report.modes.candidate.versusStock.enterToFirstText.median.deltaMs, 320)
  assert.equal(report.modes.candidate.versusStock.enterToFirstText.median.overLimit, true)
})

test('flags a slowdown at p95 when both series and the combined result exceed the limit', () => {
  const data = fixture()
  for (const index of [2, 3]) data.run(index).samples.at(-1).ms.longestGap = 110
  const report = data.compare()

  assert.equal(report.status, 'regression')
  assert.deepEqual(report.candidateVsReference.overLimit,
    [{ metric: 'longestGap', statistic: 'p95', confirmed: true }])
})

test('requests a recheck when the overall slowdown fails to repeat in the reverse series', () => {
  const data = fixture()
  setWarmMetric(data.run(2), 'enterToUser', 190)
  const report = data.compare()

  assert.equal(report.status, 'recheck')
  assert.equal(report.candidateVsReference.overall.enterToUser.median.overLimit, true)
  assert.equal(report.candidateVsReference.reverse.enterToUser.median.overLimit, false)
  assert.equal(report.candidateVsReference.overLimit.every(metric => !metric.confirmed), true)
})

test('keeps short series diagnostic even when both suggest a slowdown', () => {
  const data = fixture({ samplesPerRun: 2 })
  for (const index of [2, 3]) setWarmMetric(data.run(index), 'enterToFirstText', 900)
  const report = data.compare()

  assert.equal(report.status, 'diagnostic')
  assert.equal(report.warmSamplesPerMode, 2)
  assert.deepEqual(report.timing, { diagnostic: true, reasons: ['insufficient-repetitions'] })
  assert.equal(report.candidateVsReference.overLimit.some(check => check.confirmed), true)
  assert.equal(fixture({ samplesPerRun: 10, includeCandidate: false }).compare().status, 'diagnostic')
})

test('blocks a short run that loses the end of the chat and keeps the sample evidence', () => {
  const data = fixture({ samplesPerRun: 2 })
  const broken = { endMarkerVisible: false, atEnd: false, following: false, distancePx: 92.5, settledAtEnd: false }
  data.run(2).samples[1].behavior = broken
  const report = data.compare()

  assert.equal(report.status, 'behavior-failed')
  assert.deepEqual(report.behaviorFailureRoles, ['candidate'])
  assert.deepEqual(report.timing, { diagnostic: true, reasons: ['candidate-behavior-failed', 'insufficient-repetitions'] })
  assert.deepEqual(report.modes.candidate.behavior, {
    failureCount: 1, failures: [{ file: data.suite.runs[2].file, ordinal: '02', ...broken }],
  })
  assert.equal(report.modes.candidate.warm.enterToFirstText.median, 188)
})

test('reports problems with the reference and keeps any timing slowdown diagnostic', () => {
  for (const includeCandidate of [false, true]) {
    const data = fixture({ includeCandidate })
    data.run(1).samples.at(-1).behavior.following = false
    if (includeCandidate) {
      for (const index of [2, 3]) setWarmMetric(data.run(index), 'enterToFirstText', 480)
    }
    const report = data.compare()

    assert.equal(report.status, 'baseline-needs-fix')
    assert.deepEqual(report.behaviorFailureRoles, ['reference'])
    assert.deepEqual(report.timing, { diagnostic: true, reasons: ['reference-behavior-failed'] })
    assert.equal(report.modes.reference.behavior.failureCount, 1)
    if (includeCandidate) assert.equal(report.candidateVsReference.overLimit.some(check => check.confirmed), true)
  }
})

test('waives only the known 0.15.141 reference scroll defect and still blocks candidate failures', () => {
  const reference = '23c1e9904f731f5a487d4aa07e972ed2b11ce5e0b101b172dfcfe49f6b45ee9b'
  const data = fixture({ reference })
  data.run(1).samples.at(-1).behavior.settledAtEnd = false
  let report = data.compare()
  assert.equal(report.status, 'pass')
  assert.equal(report.initialReferenceScrollFailure, true)
  assert.deepEqual(report.behaviorFailureRoles, ['reference'])
  assert.deepEqual(report.timing, { diagnostic: false, reasons: [] })
  for (const index of [2, 3]) setWarmMetric(data.run(index), 'enterToComposer', 400)
  assert.equal(data.compare().status, 'regression')
  data.run(2).samples[0].behavior.settledAtEnd = false
  report = data.compare()
  assert.equal(report.status, 'behavior-failed')
  assert.deepEqual(report.behaviorFailureRoles, ['reference', 'candidate'])
})

test('blocks when clean Hermes loses the end of its chat even in a cold sample', () => {
  const data = fixture()
  data.run(0).samples[0].behavior.endMarkerVisible = false
  const report = data.compare()

  assert.equal(report.status, 'behavior-failed')
  assert.deepEqual(report.behaviorFailureRoles, ['stock'])
  assert.deepEqual(report.timing, { diagnostic: true, reasons: ['stock-behavior-failed'] })
  assert.equal(report.modes.stock.behavior.failures[0].ordinal, '01')
})

test('rejects incomplete or incomparable runs', () => {
  const broken = [
    [data => { data.suite.runs[1].role = 'candidate' }, /expected order/],
    [data => { data.suite.runs[1].file = '../wrong.json' }, /JSON filename/],
    [data => { data.suite.runs[1].file = data.suite.runs[0].file.toUpperCase() }, /repeated result file/],
    [data => { data.suite.runtime.tree_sha256 = '' }, /suite.runtime.tree_sha256/],
    [data => { delete data.suite.electronSha256 }, /suite.electronSha256/],
    [data => { data.run(0).pluginHash = sha('7') }, /stock run must be plugin-free/],
    [data => { data.run(2).archiveSha256 = sha('9') }, /different archive/],
    [data => { data.run(3).backendSha256 = sha('9') }, /different archives, plugin modules or backends/],
    [data => { data.run(4).viewport.scale = 1.25 }, /different Desktop, fixture, GPU or viewport/],
    [data => { data.run(4).fixtureSha256 = sha('9') }, /different Desktop, fixture, GPU or viewport/],
    [data => { data.run(4).desktopRendererSha256 = sha('9') }, /different Desktop, fixture, GPU or viewport/],
    [data => { data.run(5).viewport.focused = false }, /invalid focused GPU viewport/],
    [data => { data.run(5).reading.shiftPx = -2.01 }, /reading position or jump/],
    [data => { data.run(5).reading.jumpedToEnd = false }, /reading position or jump/],
    [data => { data.run(1).samples.pop() }, /expected 11 complete samples/],
    [data => { data.run(2).samples[3].mountedPriorTurns = 3 }, /four mounted responses/],
    [data => { data.run(2).samples[0].ordinal = '02' }, /incorrect ordinal/],
    [data => { data.run(2).samples[3].ms.enterToFirstText = null }, /invalid enterToFirstText/],
    [data => { data.run(3).samples[0].ms.longestGap = 0 }, /invalid longestGap/],
    [data => { data.run(3).samples[0].streamIntervals = 0 }, /expected at least one stream frame interval/],
    [data => { data.run(3).samples[0].gapsOver50 = 6 }, /invalid frame gap count/],
    [data => { delete data.run(3).samples[0].behavior }, /invalid scroll behavior/],
    [data => { data.run(3).samples[0].behavior.atEnd = 'true' }, /invalid scroll behavior/],
    [data => { data.run(3).samples[0].behavior.distancePx = -10 }, /invalid scroll behavior/],
    [data => { data.run(3).samples[0].behavior.distancePx = 123 }, /inconsistent end distance/],
  ]
  for (const [edit, message] of broken) {
    const data = fixture()
    edit(data)
    assert.throws(() => data.compare(), message)
  }
})

test('CLI reports successful, blocked and invalid runs with the expected exit codes', t => {
  const folder = mkdtempSync(join(tmpdir(), 'hcv-stream-report-'))
  t.after(() => {
    for (const file of readdirSync(folder)) unlinkSync(join(folder, file))
    rmdirSync(folder)
  })
  const script = fileURLToPath(new URL('./chat-stream-performance-report.mjs', import.meta.url))
  const suiteFile = join(folder, 'suite.json')
  const data = fixture()
  const invoke = () => {
    writeFileSync(suiteFile, JSON.stringify(data.suite))
    for (const [file, value] of data.records) writeFileSync(join(folder, file), JSON.stringify(value))
    const result = spawnSync(process.execPath, [script, suiteFile], { encoding: 'utf8', windowsHide: true })
    assert.ifError(result.error)
    assert.equal(result.stderr, '')
    return [result.status, JSON.parse(result.stdout).status]
  }

  assert.deepEqual(invoke(), [0, 'pass'])
  setWarmMetric(data.run(2), 'enterToFirstText', 480)
  assert.deepEqual(invoke(), [1, 'recheck'])
  setWarmMetric(data.run(3), 'enterToFirstText', 480)
  assert.deepEqual(invoke(), [1, 'regression'])
  data.run(1).samples[0].behavior.following = false
  assert.deepEqual(invoke(), [1, 'baseline-needs-fix'])
  data.run(2).samples[0].behavior.distancePx = 123
  data.run(2).samples[0].behavior.atEnd = false
  assert.deepEqual(invoke(), [1, 'behavior-failed'])
  data.run(5).theme = 'codex-workspace'
  assert.deepEqual(invoke(), [2, 'invalid'])
})

test('combines the gate for each order with the overall gate', () => {
  const values = (a, b = a) => [...Array(5).fill(a), ...Array(5).fill(b)]
  const low = values(80, 200), mid = values(160)
  const hidden = [...Array(5).fill(150), ...Array(4).fill(170), 240]
  for (const [status, a, b, x, y, flags] of [
    ['pass', low, mid, low, mid, [false, false, false]],
    ['recheck', low, mid, hidden, mid, [false, true, false]],
    ['regression', low, mid, hidden, values(150, 220), [false, true, true]],
    ['recheck', values(100, 300), values(120), values(195), values(120), [true, false, false]],
  ]) {
    const data = fixture()
    for (const [i, times] of [[1, a], [4, b], [2, x], [3, y]]) {
      data.run(i).samples.slice(1).forEach(({ ms }, n) => {
        Object.assign(ms, { enterToFirstText: times[n], enterToUser: 60, enterToComposer: 45 })
      })
    }
    const report = data.compare()
    assert.deepEqual(['overall', 'forward', 'reverse'].map(order =>
      report.candidateVsReference[order].enterToFirstText.median.overLimit), flags)
    assert.equal(report.status, status)
  }
})
