import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// Compatibility entry point. The shared chat-approval scenario now includes
// the multifile, same-name and secondary-panel cases. No copied spec is needed.
const project = path.resolve(import.meta.dirname, '..')
const overlay = path.join(project, '.local', 'hermes-approval-core')
for (const name of [
  'sitecustomize.py', 'hermes_cli/main.py', 'gateway/__init__.py', 'gateway/session_ancillary.py',
  'tools/__init__.py', 'tools/file_tools.py', 'tools/file_tools_write_guards.py',
  'tools/approval_gateway_wait.py', 'tools/approval.py', 'tools/hcv_approval_preview.py',
]) {
  const file = path.join(overlay, name)
  assert(fs.statSync(file, { throwIfNoEntry: false })?.isFile(),
    'Missing approval overlay file ' + name + '. Check scripts/stage-hermes-approval-core.py.')
}
const preview = fs.readFileSync(path.join(project, 'source', 'hermes-approval', 'preview.py'))
assert(preview.equals(fs.readFileSync(path.join(overlay, 'tools', 'hcv_approval_preview.py'))),
  'Staged approval preview differs from the current source.')
console.log('Approval overlay inputs checked. Use verification/run-approval-core.ps1 for the background test.')
