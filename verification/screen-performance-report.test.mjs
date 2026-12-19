
import assert from 'node:assert/strict'
import test from 'node:test'
import { actionNames, compareSuite } from './screen-performance-report.mjs'

const sha = ch => ch.repeat(64)
const sample = ms => ({ ms, inputDelayMs: 1, styleMs: Math.max(0, ms - 5), workMs: ms })

function fixture(warmPerRun = 10) {
  const labels = ['stock-1', 'reference-1', 'candidate-1', 'candidate-2', 'reference-2', 'stock-2']
  const values = { stock: 50, reference: 100, candidate: 55 }
  const suite = { schema: 1, warmPerRun, desktopHostSha256: sha('e'), electronExeSha256: sha('f') }
  suite.runs = labels.map(label => {
    const [role, round] = label.split('-')
    return {
      role, label, round: Number(round), exitCode: 0, file: label + '.json',
      archiveSha256: role === 'stock' ? null : sha(role === 'reference' ? '1' : '2'),
      pluginHash: role === 'stock' ? null : sha(role === 'reference' ? '3' : '4'),
    }
  })
  const results = Object.fromEntries(suite.runs.map(run => [run.file, {
    schema: 1, desktop: '0.23.1+2062', electron: '44.9.3', gpu: 'enabled',
    desktopHostSha256: sha('e'), desktopRendererSha256: sha('b'), fixtureSha256: sha('a'),
    viewport: { width: 1440, height: 920, focused: true, scale: 1 },
    mode: run.role === 'stock' ? 'baseline' : 'candidate',
    theme: run.role === 'stock' ? 'nous' : 'codex-workspace',
    archiveSha256: run.archiveSha256, pluginHash: run.pluginHash,
    backendSha256: run.role === 'stock' ? null : sha('c'),
    actions: Object.fromEntries(actionNames.map(name => [name, {
      firstSample: sample(2000 + run.round),
      samples: Array.from({ length: warmPerRun }, () => sample(values[run.role])),
    }])),
  }]))
  return { suite, results, summarize: () => compareSuite(suite, file => results[file]) }
}

test('two directions pool 20 warm samples per action and keep first samples separate', () => {
  const report = fixture().summarize()
  assert.equal(report.status, 'complete')
  assert.equal(report.gate.status, 'pass')
  for (const mode of Object.values(report.modes)) {
    assert(Object.values(mode.actions).every(row => row.warmCount === 20))
  }
  assert.deepEqual(report.modes.candidate.actions['model-warm'],
    { warmCount: 20, medianMs: 55, p95Ms: 55, medianStyleMs: 50,
      first: [{ round: 1, ms: 2001 }, { round: 2, ms: 2002 }] })
  assert.equal(report.comparisons['model-warm'].p95Ms.gapClosedPercent, 90)
})

test('baseline without a candidate reports the Hermes target and the gaps', () => {
  const { suite, results } = fixture()
  suite.runs = suite.runs.filter(run => run.role !== 'candidate')
  const report = compareSuite(suite, file => results[file])
  assert.equal(report.gate.status, 'baseline')
  assert.equal(report.comparisons['model-warm'].medianMs.targetMs, 67)
  assert.equal(report.comparisons['model-warm'].medianMs.withinTarget, false)
})

test('repeatable slowdowns fail an otherwise complete series', () => {
  const { results, summarize } = fixture()
  for (const order of [1, 2]) {
    results[`candidate-${order}.json`].actions['nav.chat.left.warm.long'].samples.fill(sample(130))
    const tail = results[`candidate-${order}.json`].actions['effort-open'].samples
    tail[8] = tail[9] = sample(160)
  }
  const { status, gate } = summarize()
  assert.equal(status, 'complete')
  assert.equal(gate.status, 'regression')
  assert.deepEqual(gate.breaches, [
    { action: 'effort-open', timing: 'p95Ms', candidateMs: 160, limitMs: 132, ordersOverLimit: [1, 2] },
    { action: 'nav.chat.left.warm.long', timing: 'medianMs', candidateMs: 130, limitMs: 117, ordersOverLimit: [1, 2] },
  ])
})

test('a slowdown in one order requires a repeat', () => {
  const { results, summarize } = fixture()
  results['candidate-1.json'].actions['model-warm'].samples.fill(sample(200))
  const { gate } = summarize()
  assert.equal(gate.status, 'recheck')
  assert.deepEqual(gate.breaches.map(breach => breach.ordersOverLimit), [[1], [1]])
})

test('a scenario at the Hermes target cannot spend the allowance twice', () => {
  const { results, summarize } = fixture()
  for (const order of [1, 2]) {
    results[`reference-${order}.json`].actions['model-warm'].samples.fill(sample(60))
    results[`candidate-${order}.json`].actions['model-warm'].samples.fill(sample(68))
  }
  const report = summarize()
  assert.equal(report.gate.status, 'regression')
  assert.equal(report.comparisons['model-warm'].medianMs.limitMs, 67)
})

test('incomplete and short samples produce diagnostic only', () => {
  const test = fixture()
  test.results['stock-2.json'].actions['effort-open'].samples.pop()
  const report = test.summarize()
  assert.equal(report.status, 'diagnostic-insufficient-samples')
  assert.equal(report.modes.stock.actions['effort-open'].p95Ms, null)
  assert.equal(report.comparisons, null)
  assert.equal(report.gate, null)
  assert(report.issues.some(entry => entry.includes('stock-2/effort-open: 9/10 warm')))
  assert.equal(fixture(1).summarize().status, 'diagnostic-insufficient-samples')
})

test('artifact mismatch or environment change are rejected', () => {
  const test = fixture()
  test.results['reference-2.json'].archiveSha256 = sha('5')
  test.results['candidate-1.json'].desktopRendererSha256 = sha('6')
  const report = test.summarize()
  assert.equal(report.status, 'invalid-series')
  assert(report.issues.some(entry => entry.includes('reference-2 has a different archive')))
  assert(report.issues.some(entry => entry.includes('candidate-1 changed the benchmark environment')))
})

test('crashed run leaves a diagnostic even if its raw rows look complete', () => {
  const test = fixture()
  test.suite.runs[1].exitCode = 1
  const report = test.summarize()
  assert.equal(report.status, 'diagnostic-insufficient-samples')
  assert(report.issues.some(entry => entry.includes('reference-1 exited with 1')))
})

test('a different launch order cannot pass', () => {
  const test = fixture()
  const last = test.suite.runs.pop()
  test.suite.runs.splice(2, 0, last)
  assert.equal(test.summarize().status, 'invalid-series')
})
