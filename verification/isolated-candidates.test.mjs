import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir())
  const root = fs.mkdtempSync(path.join(parent, 'hcv candidates-'))
  t.after(async () => {
    assert.equal(fs.realpathSync(root), root)
    assert.equal(path.dirname(root), parent)
    await fs.promises.rm(root, { recursive: true })
    assert.equal(fs.existsSync(root), false)
  })
  const put = (name, data) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, data)
  }
  for (const name of ['usage-candidate-entry.js', 'build-approval-core-e2e.mjs', 'run-approval-core.ps1']) {
    put('verification/' + name, fs.readFileSync(path.join(import.meta.dirname, name)))
  }
  return { root, put }
}

test('the usage candidate keeps the original plugin registration', async t => {
  const { root, put } = fixture(t)
  put('package.json', '{"type":"module"}')
  put('source/plugin.js', 'export default { register(ctx) { ctx.registerSettingsPage({id:"usage"}) } }')
  const candidate = await import(pathToFileURL(path.join(root, 'verification/usage-candidate-entry.js')))
  const pages = []
  candidate.default.register({ registerSettingsPage: page => pages.push(page.id) })
  assert.deepEqual(pages, ['usage'])
})

function approval(t) {
  const { root, put } = fixture(t)
  const folder = '.local/hermes-approval-core'
  for (const name of ['sitecustomize.py', 'hermes_cli/main.py', 'gateway/__init__.py', 'gateway/session_ancillary.py',
    'tools/__init__.py', 'tools/file_tools.py', 'tools/file_tools_write_guards.py', 'tools/approval_gateway_wait.py',
    'tools/approval.py', 'tools/hcv_approval_preview.py']) put(folder + '/' + name, '# fixture')
  put('source/hermes-approval/preview.py', '# fixture')
  put('.local/approval-candidate.js', 'fixture')
  put('verification/run-local.ps1', "throw 'Direct call without desktop isolation'")
  const run = (binary, args) => spawnSync(binary, args, {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 15000,
    env: { ...process.env, HERMES_VISUAL_TIMELINE_CORE: 'previous' },
  })
  return { root, put, run, folder }
}

test('approval preflight reads the overlay without generating a second suite', t => {
  const { root, put, run } = approval(t)
  const check = () => run(process.execPath, ['verification/build-approval-core-e2e.mjs'])
  const result = check()
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(fs.readdirSync(path.join(root, '.local')).sort(), ['approval-candidate.js', 'hermes-approval-core'])
  put('source/hermes-approval/preview.py', '# changed')
  assert.match(check().stderr, /preview differs/)
})

const windows = { skip: process.platform !== 'win32' }
const shell = ['-NoProfile', '-NonInteractive', '-Command']
const command = '& ./verification/run-approval-core.ps1 -EvidenceVersion probe-1'

test('a checkout without the private launcher cannot run the old visible fixture', windows, t => {
  const { run } = approval(t)
  const result = run('pwsh', [...shell, command])
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Private Windows desktop launcher unavailable/)
})

test('approval forwards the overlay and status through the private launcher only', windows, t => {
  const { root, put, run, folder } = approval(t)
  // The fake launcher records the handoff. No real desktop, gateway or window.
  put('scripts/release_queue_live_job.py', '# fixture')
  put('scripts/release_desktop.py', [
    'import json, os, sys',
    'print(json.dumps([os.environ["HERMES_VISUAL_TIMELINE_CORE"], *sys.argv[1:]]))',
    'sys.exit(27)',
  ].join('\n'))
  const result = run('pwsh', [...shell, command +
    '; if ($env:HERMES_VISUAL_TIMELINE_CORE -ne "previous") { exit 28 }; exit $LASTEXITCODE'])
  assert.equal(result.status, 27, result.stderr)
  const [core, mode, pwsh, ...args] = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
  assert.equal(core, path.join(root, folder))
  assert.equal(mode, '--local')
  assert.equal(path.basename(pwsh).toLowerCase(), 'pwsh.exe')
  assert.deepEqual(args, ['-Focus', 'chat-approval', '-Plugin', path.join(root, '.local/approval-candidate.js'),
    '-EvidenceVersion', 'probe-1'])
})
