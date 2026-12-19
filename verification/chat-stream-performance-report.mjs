import { lstatSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const focus = 'chat-stream-performance'
const metrics = ['enterToComposer', 'enterToUser', 'enterToFirstText', 'longestGap']
const allowances = { median: 17, p95: 32 }
const relativeAllowance = 0.1
const fullSampleCount = 11
const initialReferenceSha256 = '23c1e9904f731f5a487d4aa07e972ed2b11ce5e0b101b172dfcfe49f6b45ee9b'
const exitCodes = {
  'baseline-recorded': 0, diagnostic: 0, pass: 0,
  'behavior-failed': 1, 'baseline-needs-fix': 1, regression: 1, recheck: 1, invalid: 2,
}
const behaviorIndicators = ['endMarkerVisible', 'atEnd', 'following', 'settledAtEnd']

function requireValue(condition, message) {
  if (!condition) throw new Error(message)
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sha256(value, label) {
  requireValue(typeof value === 'string' && value.length === 64 && /^[0-9a-f]+$/i.test(value),
    label + ': expected a SHA-256 checksum')
  return value.toLowerCase()
}

function version(value, label) {
  requireValue(typeof value === 'string' && value.trim() === value && value.length > 0,
    label + ': expected a version')
  return value
}

function pinnedRuntime(runtime) {
  requireValue(isObject(runtime) && typeof runtime.runtime_id === 'string' &&
    runtime.runtime_id.length === 32 && /^[0-9a-f]+$/.test(runtime.runtime_id),
    'suite.runtime: expected a private test runtime ID')
  return {
    runtime_id: runtime.runtime_id,
    manifest_sha256: sha256(runtime.manifest_sha256, 'suite.runtime.manifest_sha256'),
    tree_sha256: sha256(runtime.tree_sha256, 'suite.runtime.tree_sha256'),
  }
}

function readSample(sample, index, file) {
  const ordinal = String(index + 1).padStart(2, '0')
  const label = file + ' sample ' + ordinal
  requireValue(isObject(sample) && sample.ordinal === ordinal, label + ': incorrect ordinal')
  requireValue(sample.mountedPriorTurns === 4, label + ': expected four mounted responses')
  const { gapsOver50, streamIntervals } = sample
  requireValue(Number.isSafeInteger(streamIntervals) && streamIntervals >= 1,
    label + ': expected at least one stream frame interval')
  requireValue(Number.isSafeInteger(gapsOver50) && gapsOver50 >= 0 && gapsOver50 <= streamIntervals,
    label + ': invalid frame gap count')
  requireValue(isObject(sample.ms), label + ': missing measurements')
  const ms = {}
  for (const metric of metrics) {
    const value = sample.ms[metric]
    requireValue(Number.isFinite(value) && value >= 0, label + ': invalid ' + metric)
    ms[metric] = value
  }
  requireValue(ms.longestGap > 0, label + ': invalid longestGap')
  const behavior = sample.behavior
  requireValue(isObject(behavior) && behaviorIndicators.every(key => typeof behavior[key] === 'boolean') &&
    Number.isFinite(behavior.distancePx) && behavior.distancePx >= 0, label + ': invalid scroll behavior')
  requireValue(behavior.atEnd === (behavior.distancePx <= 3), label + ': inconsistent end distance')
  const { endMarkerVisible, atEnd, following, distancePx, settledAtEnd } = behavior
  return { ordinal, gapsOver50, streamIntervals, ms,
    behavior: { endMarkerVisible, atEnd, following, distancePx, settledAtEnd } }
}

function validateRun(record, entry, samplesPerRun) {
  const { role, file } = entry
  const stock = role === 'stock'
  requireValue(isObject(record) && record.schema === 1 && record.focus === focus,
    file + ': invalid scenario or result schema')
  requireValue(record.mode === (stock ? 'baseline' : 'candidate') &&
    record.theme === (stock ? 'nous' : 'codex-workspace'), file + ': incorrect mode or theme')

  let artifact = null
  if (stock) {
    requireValue(entry.archiveSha256 === null && record.archiveSha256 === null &&
      record.pluginHash === null && record.backendSha256 === null, file + ': stock run must be plugin-free')
  } else {
    artifact = {
      archiveSha256: sha256(record.archiveSha256, file + ' archiveSha256'),
      pluginHash: sha256(record.pluginHash, file + ' pluginHash'),
      backendSha256: sha256(record.backendSha256, file + ' backendSha256'),
    }
    requireValue(artifact.archiveSha256 === sha256(entry.archiveSha256, 'suite ' + file + ' archiveSha256'),
      file + ': result belongs to a different archive')
  }

  const { viewport, gpu } = record
  requireValue(isObject(viewport) && viewport.focused === true && gpu === 'enabled' &&
    Number.isSafeInteger(viewport.width) && viewport.width > 0 &&
    Number.isSafeInteger(viewport.height) && viewport.height > 0 &&
    Number.isFinite(viewport.scale) && viewport.scale > 0, file + ': invalid focused GPU viewport')
  const environment = {
    desktop: version(record.desktop, file + ' desktop'),
    electron: version(record.electron, file + ' electron'),
    desktopHostSha256: sha256(record.desktopHostSha256, file + ' desktopHostSha256'),
    desktopRendererSha256: sha256(record.desktopRendererSha256, file + ' desktopRendererSha256'),
    fixtureSha256: sha256(record.fixtureSha256, file + ' fixtureSha256'),
    viewport: { width: viewport.width, height: viewport.height, scale: viewport.scale, focused: true },
    gpu,
  }

  requireValue(Array.isArray(record.samples) && record.samples.length === samplesPerRun,
    file + ': expected ' + samplesPerRun + ' complete samples')
  const { reading } = record
  requireValue(isObject(reading) && reading.jumpedToEnd === true &&
    Number.isFinite(reading.shiftPx) && Math.abs(reading.shiftPx) <= 2,
    file + ': reading position or jump to the end failed')
  const [cold, ...warm] = record.samples.map((sample, index) => readSample(sample, index, file))
  return { file, artifact, environment, cold, warm, reading: { shiftPx: reading.shiftPx, jumpedToEnd: true } }
}

function summarize(samples) {
  return Object.fromEntries(metrics.map(metric => {
    const sorted = samples.map(sample => sample.ms[metric]).sort((a, b) => a - b)
    const middle = (sorted.length - 1) / 2
    const low = sorted[Math.floor(middle)]
    const high = sorted[Math.ceil(middle)]
    return [metric, { median: low + (high - low) / 2, p95: sorted[Math.ceil(sorted.length * 0.95) - 1] }]
  }))
}

function compareMeasurements(reference, measured) {
  return Object.fromEntries(metrics.map(metric => [metric, Object.fromEntries(
    Object.entries(allowances).map(([statistic, minimum]) => {
      const referenceMs = reference[metric][statistic]
      const measuredMs = measured[metric][statistic]
      const allowanceMs = Math.max(minimum, referenceMs * relativeAllowance)
      return [statistic, {
        referenceMs, measuredMs, deltaMs: measuredMs - referenceMs, allowanceMs,
        overLimit: measuredMs > referenceMs + allowanceMs,
      }]
    }),
  )]))
}

function compareCandidate(reference, candidate) {
  const overall = compareMeasurements(reference.warm, candidate.warm)
  const forward = compareMeasurements(reference.forward.warm, candidate.forward.warm)
  const reverse = compareMeasurements(reference.reverse.warm, candidate.reverse.warm)
  const overLimit = []
  for (const metric of metrics) {
    for (const statistic of Object.keys(allowances)) {
      if ([overall, forward, reverse].some(order => order[metric][statistic].overLimit)) {
        overLimit.push({
          metric, statistic,
          confirmed: forward[metric][statistic].overLimit && reverse[metric][statistic].overLimit,
        })
      }
    }
  }
  return { overall, forward, reverse, overLimit }
}

function runSummary(run) {
  return { file: run.file, cold: run.cold, warm: summarize(run.warm), reading: run.reading }
}

function summarizeBehavior(forward, reverse) {
  const failures = []
  for (const { file, cold, warm } of [forward, reverse]) {
    for (const { ordinal, behavior } of [cold, ...warm]) {
      if (!behaviorIndicators.every(key => behavior[key])) failures.push({ file, ordinal, ...behavior })
    }
  }
  return { failureCount: failures.length, failures }
}

export function compareSuite(suite, readRun) {
  requireValue(isObject(suite) && suite.schema === 1, 'Invalid suite schema')
  const { samplesPerRun } = suite
  requireValue(Number.isInteger(samplesPerRun) && samplesPerRun >= 2 && samplesPerRun <= fullSampleCount,
    'suite.samplesPerRun must be from 2 to ' + fullSampleCount)
  const runtime = pinnedRuntime(suite.runtime)
  const electronSha256 = sha256(suite.electronSha256, 'suite.electronSha256')
  requireValue(Array.isArray(suite.runs) && [4, 6].includes(suite.runs.length),
    'Expected two runs of each measurement mode')
  const roles = suite.runs.length === 6 ? ['stock', 'reference', 'candidate'] : ['stock', 'reference']
  const order = [...roles, ...roles.toReversed()]
  const files = new Set()
  const runs = suite.runs.map((entry, index) => {
    requireValue(isObject(entry) && entry.role === order[index],
      'suite.runs: expected order ' + order.join(', '))
    requireValue(typeof entry.file === 'string' && /^[a-z0-9][a-z0-9_.-]*\.json$/i.test(entry.file) &&
      !/[\r\n]/.test(entry.file), 'suite.runs: expected a JSON filename in the suite directory')
    const name = entry.file.toLowerCase()
    requireValue(!files.has(name), 'suite.runs: repeated result file ' + entry.file)
    files.add(name)
    return validateRun(readRun(entry.file), entry, samplesPerRun)
  })

  const environment = runs[0].environment
  for (const run of runs) {
    requireValue(JSON.stringify(run.environment) === JSON.stringify(environment),
      run.file + ': different Desktop, fixture, GPU or viewport')
  }
  const modes = {}
  for (const [index, role] of roles.entries()) {
    const forward = runs[index]
    const reverse = runs.at(-index - 1)
    requireValue(JSON.stringify(forward.artifact) === JSON.stringify(reverse.artifact),
      role + ': different archives, plugin modules or backends across runs')
    modes[role] = {
      artifact: forward.artifact,
      forward: runSummary(forward),
      reverse: runSummary(reverse),
      warm: summarize([...forward.warm, ...reverse.warm]),
      behavior: summarizeBehavior(forward, reverse),
    }
  }
  for (const role of roles) {
    modes[role].versusStock = compareMeasurements(modes.stock.warm, modes[role].warm)
  }

  const candidateVsReference = modes.candidate ? compareCandidate(modes.reference, modes.candidate) : null
  const behaviorFailureRoles = roles.filter(role => modes[role].behavior.failureCount > 0)
  const initialReferenceScrollFailure = Boolean(modes.candidate &&
    modes.reference.artifact.archiveSha256 === initialReferenceSha256 && behaviorFailureRoles.includes('reference'))
  const timingDiagnosticReasons = behaviorFailureRoles
    .filter(role => role !== 'reference' || !initialReferenceScrollFailure).map(role => role + '-behavior-failed')
  if (samplesPerRun < fullSampleCount) timingDiagnosticReasons.push('insufficient-repetitions')
  const timing = { diagnostic: timingDiagnosticReasons.length > 0, reasons: timingDiagnosticReasons }

  let status = 'diagnostic'
  if (behaviorFailureRoles.includes('stock') || behaviorFailureRoles.includes('candidate')) {
    status = 'behavior-failed'
  } else if (behaviorFailureRoles.includes('reference') && !initialReferenceScrollFailure) {
    status = 'baseline-needs-fix'
  } else if (samplesPerRun === fullSampleCount) {
    if (!candidateVsReference) status = 'baseline-recorded'
    else if (candidateVsReference.overLimit.some(check => check.confirmed)) status = 'regression'
    else if (candidateVsReference.overLimit.length > 0) status = 'recheck'
    else status = 'pass'
  }
  return {
    schema: 1, focus, status, runtime, environment: { ...environment, electronSha256 }, samplesPerRun,
    warmSamplesPerMode: (samplesPerRun - 1) * 2,
    allowances: { medianMs: allowances.median, p95Ms: allowances.p95, relative: relativeAllowance },
    modes, behaviorFailureRoles, initialReferenceScrollFailure, timing, candidateVsReference,
  }
}

function readJson(file) {
  requireValue(lstatSync(file).isFile(), 'Expected a regular JSON file: ' + file)
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

function main() {
  let report
  try {
    requireValue(process.argv.length === 3, 'Usage: node chat-stream-performance-report.mjs <suite.json>')
    const list = resolve(process.argv[2])
    report = compareSuite(readJson(list), file => readJson(join(dirname(list), file)))
  } catch (error) {
    report = { schema: 1, status: 'invalid', error: error.message }
  }
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  process.exitCode = exitCodes[report.status]
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
