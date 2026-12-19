
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const actionNames = [
  'model-warm', 'effort-open', 'nav.palette.open', 'nav.settings.open',
  'nav.chat.left.warm.long', 'nav.sessions.close', 'nav.sessions.close-backdrop',
]
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const finite = value => Number.isFinite(value) && value >= 0
const metric = ({ ms, inputDelayMs, styleMs, workMs } = {}) => [ms, inputDelayMs, styleMs, workMs].every(finite)
const round = value => Math.round(value * 100) / 100
const median = values => (values[(values.length - 1) >> 1] + values[values.length >> 1]) / 2
const p95 = values => values[Math.ceil(values.length * 0.95) - 1]
const timings = ['medianMs', 'p95Ms']
const absoluteAllowanceMs = { medianMs: 17, p95Ms: 32 }
const limitFor = (value, key) => round(value + Math.max(absoluteAllowanceMs[key], value * 0.1))

function summarize(samples, first, minSamplesForP95 = 20) {
  const values = samples.map(item => item.ms).sort((a, b) => a - b)
  const style = samples.map(item => item.styleMs).sort((a, b) => a - b)
  return {
    warmCount: values.length,
    medianMs: values.length ? round(median(values)) : null,
    p95Ms: values.length >= minSamplesForP95 ? p95(values) : null,
    medianStyleMs: style.length ? round(median(style)) : null,
    first,
  }
}

function compareTimings(modes, collected) {
  const breaches = []
  const actions = Object.fromEntries(actionNames.map(name => {
    const stock = modes.stock.actions[name]
    const reference = modes.reference.actions[name]
    const candidate = modes.candidate?.actions[name]
    const rounds = candidate && [1, 2].map(order => Object.fromEntries(
      ['stock', 'reference', 'candidate'].map(role => [
        role, summarize(collected[role][name].byOrder[order], [], 1),
      ]),
    ))
    return [name, Object.fromEntries(timings.map(key => {
      const targetMs = limitFor(stock[key], key)
      const referenceLimitMs = limitFor(reference[key], key)
      // Once a scenario reaches the Hermes target, preserve that budget.
      const keepTarget = reference[key] <= targetMs
      const limitMs = keepTarget ? Math.min(targetMs, referenceLimitMs) : referenceLimitMs
      const candidateMs = candidate?.[key] ?? null
      if (candidateMs !== null && candidateMs > limitMs) {
        const ordersOverLimit = rounds.flatMap(({ stock, reference, candidate }, index) => {
          const referenceLimit = limitFor(reference[key], key)
          const pairedLimit = keepTarget ? Math.min(referenceLimit, limitFor(stock[key], key)) : referenceLimit
          return candidate[key] > pairedLimit ? [index + 1] : []
        })
        breaches.push({ action: name, timing: key, candidateMs, limitMs, ordersOverLimit })
      }
      return [key, {
        referenceMinusStockMs: round(reference[key] - stock[key]),
        candidateMinusReferenceMs: candidate ? round(candidateMs - reference[key]) : null,
        candidateMinusStockMs: candidate ? round(candidateMs - stock[key]) : null,
        gapClosedPercent: candidate && reference[key] > stock[key]
          ? round(100 * (reference[key] - candidateMs) / (reference[key] - stock[key])) : null,
        targetMs,
        limitMs,
        withinTarget: (candidateMs ?? reference[key]) <= targetMs,
      }]
    }))]
  }))
  const confirmed = breaches.some(breach => breach.ordersOverLimit.length === 2)
  let status = 'baseline'
  if (modes.candidate) {
    status = 'pass'
    if (breaches.length) status = confirmed ? 'regression' : 'recheck'
  }
  return { actions, gate: { status, breaches } }
}

function identity(record) {
  const viewport = record.viewport
  if (typeof record.desktop !== 'string' || typeof record.electron !== 'string' ||
      !sha(record.desktopHostSha256) || !sha(record.desktopRendererSha256) || !sha(record.fixtureSha256) ||
      record.gpu !== 'enabled' || viewport?.focused !== true ||
      ![viewport.width, viewport.height, viewport.scale].every(value => Number.isFinite(value) && value > 0)) return null
  return {
    desktop: record.desktop, electron: record.electron,
    desktopHostSha256: record.desktopHostSha256, desktopRendererSha256: record.desktopRendererSha256,
    fixtureSha256: record.fixtureSha256, gpu: record.gpu,
    viewport: { width: viewport.width, height: viewport.height, scale: viewport.scale, focused: true },
  }
}

function artifactMatches(record, run) {
  if (run.role === 'stock') {
    return record.mode === 'baseline' && record.theme === 'nous' && record.archiveSha256 === null &&
      record.pluginHash === null && record.backendSha256 === null && run.archiveSha256 === null && run.pluginHash === null
  }
  return record.mode === 'candidate' && record.theme === 'codex-workspace' && sha(run.archiveSha256) &&
    sha(run.pluginHash) && record.archiveSha256 === run.archiveSha256 &&
    record.pluginHash === run.pluginHash && sha(record.backendSha256)
}

function plannedOrder(suite) {
  if (suite?.schema !== 1 || !Number.isInteger(suite.warmPerRun) ||
      suite.warmPerRun < 1 || suite.warmPerRun > 20 || !sha(suite.desktopHostSha256) ||
      !sha(suite.electronExeSha256) || ![4, 6].includes(suite.runs?.length)) return null
  const forward = suite.runs.length === 4 ? ['stock', 'reference'] : ['stock', 'reference', 'candidate']
  const order = [forward, [...forward].reverse()].flatMap((roles, index) =>
    roles.map(role => ({ role, round: index + 1, label: role + '-' + (index + 1) })))
  return order.every((expected, index) => {
    const run = suite.runs[index]
    return run.role === expected.role && run.round === expected.round && run.label === expected.label &&
      run.file === expected.label + '.json'
  }) ? forward : null
}

export function compareSuite(suite, readResult) {
  const roles = plannedOrder(suite)
  if (!roles) return { schema: 1, status: 'invalid-series', issues: ['Expected the two opposite run orders.'] }
  const collected = Object.fromEntries(roles.map(role => [role, {}]))
  const errors = []
  const incomplete = []
  const artifacts = {}
  let environment = null
  if (suite.warmPerRun * 2 < 20) incomplete.push('Each mode requires at least 20 warm observations per action.')
  for (const run of suite.runs) {
    if (run.exitCode !== 0) {
      incomplete.push(run.label + ' exited with ' + (run.exitCode ?? 'no recorded code') + '.')
      continue
    }
    let record
    try { record = readResult(run.file) }
    catch (error) {
      if (error.code === 'ENOENT') incomplete.push(run.label + ' did not produce its report.')
      else errors.push(run.label + ' could not be read: ' + error.message)
      continue
    }
    if (record?.schema !== 1 || !artifactMatches(record, run)) {
      errors.push(run.label + ' has a different archive, plugin or theme.')
      continue
    }
    const current = identity(record)
    if (!current || current.desktopHostSha256 !== suite.desktopHostSha256 ||
        (environment && JSON.stringify(current) !== JSON.stringify(environment))) {
      errors.push(run.label + ' changed the benchmark environment.')
      continue
    }
    environment ??= current
    const artifact = {
      archiveSha256: record.archiveSha256, pluginHash: record.pluginHash, backendSha256: record.backendSha256,
    }
    if (artifacts[run.role] && JSON.stringify(artifact) !== JSON.stringify(artifacts[run.role])) {
      errors.push(run.label + ' changed the archive used for the opposite order.')
      continue
    }
    artifacts[run.role] = artifact
    for (const action of actionNames) {
      const row = record.actions?.[action]
      const target = collected[run.role][action] ??= { warm: [], first: [], byOrder: {} }
      if (!row || !Array.isArray(row.samples)) {
        incomplete.push(run.label + '/' + action + ': missing measurements.')
        continue
      }
      if (row.error || row.samples.length !== suite.warmPerRun || !row.firstSample) {
        incomplete.push(run.label + '/' + action + ': ' + row.samples.length + '/' + suite.warmPerRun +
          ' warm, first=' + Boolean(row.firstSample) + (row.error ? '. ' + row.error : '.'))
      }
      if ((row.firstSample && (typeof row.firstSample !== 'object' || !metric(row.firstSample))) ||
          row.samples.some(sample => !sample || typeof sample !== 'object' || !metric(sample)) ||
          row.samples.length > suite.warmPerRun) {
        errors.push(run.label + '/' + action + ': invalid measurement data.')
        continue
      }
      if (row.firstSample) target.first.push({ round: run.round, ms: row.firstSample.ms })
      target.warm.push(...row.samples)
      target.byOrder[run.round] = row.samples
    }
  }
  const modes = Object.fromEntries(roles.map(role => {
    const stats = Object.fromEntries(actionNames.map(name => {
      const data = collected[role][name]
      return [name, summarize(data?.warm ?? [], data?.first ?? [])]
    }))
    return [role, { artifact: artifacts[role] ?? null, actions: stats }]
  }))
  const status = errors.length ? 'invalid-series' : incomplete.length ? 'diagnostic-insufficient-samples' : 'complete'
  const comparison = status === 'complete' ? compareTimings(modes, collected) : null
  return {
    schema: 1, status, environment, requiredWarmPerMode: 20, modes,
    comparisons: comparison?.actions ?? null, gate: comparison?.gate ?? null,
    issues: [...errors, ...incomplete],
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const suitePath = path.resolve(process.argv[2] ?? '')
    const read = filename => JSON.parse(fs.readFileSync(filename, 'utf8'))
    const report = compareSuite(read(suitePath), file => read(path.join(path.dirname(suitePath), file)))
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = report.status === 'invalid-series' ? 2 : 1
    if (['baseline', 'pass'].includes(report.gate?.status)) process.exitCode = 0
  } catch (error) {
    console.log(JSON.stringify({ schema: 1, status: 'invalid-series', issues: [error.message] }, null, 2))
    process.exitCode = 2
  }
}
