#Requires -Version 7.0
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9-]+$')][string]$EvidenceVersion,
    [string]$Plugin = '.local\approval-candidate.js'
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
if ((Get-Location).Path -ne $project) { throw 'Run from the plugin project root.' }

# Enter the private desktop before run-local.ps1, including on a frozen
# checkout where that script does not yet request isolation on its own.
$launcher = Join-Path $project 'scripts/release_desktop.py'
if (!$IsWindows -or !(Test-Path -LiteralPath $launcher -PathType Leaf) -or
    !(Test-Path -LiteralPath (Join-Path $project 'scripts/release_queue_live_job.py') -PathType Leaf)) {
    throw 'Private Windows desktop launcher unavailable. The approval test was not started.'
}
$module = (Resolve-Path -LiteralPath $Plugin).Path
& node (Join-Path $PSScriptRoot 'build-approval-core-e2e.mjs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$previousCore = $env:HERMES_VISUAL_TIMELINE_CORE
try {
    $env:HERMES_VISUAL_TIMELINE_CORE = (Resolve-Path -LiteralPath '.local/hermes-approval-core').Path
    & python -I -B $launcher --local (Join-Path $PSHOME 'pwsh.exe') -Focus chat-approval -Plugin $module -EvidenceVersion $EvidenceVersion
    $code = $LASTEXITCODE
} finally {
    $env:HERMES_VISUAL_TIMELINE_CORE = $previousCore
}
exit $code
