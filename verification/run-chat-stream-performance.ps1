#Requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$ReferenceZip,
    [string]$CandidateZip,
    [ValidateRange(2, 11)][int]$Samples = 11,
    [Parameter(Mandatory)][string]$Output,
    [ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ReferenceSha256,
    [ValidatePattern('^[a-fA-F0-9]{64}$')][string]$CandidateSha256
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$focus = 'chat-stream-performance'

function Get-Sha256([string]$Path) {
    (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Expand-TestPackage([string]$Zip, [string]$ExpectedSha, [string]$Role) {
    $file = Get-Item -LiteralPath $Zip
    if ($file -isnot [System.IO.FileInfo]) { throw "Expected a ZIP file for $Role" }
    $folder = Join-Path $outputPath "$Role-package"
    $package = Join-Path $folder 'hermes-codex-visual'
    $source = [IO.File]::OpenRead($file.FullName)
    try {
        $sha = (Get-FileHash -InputStream $source -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($ExpectedSha -and $sha -ne $ExpectedSha) { throw "ZIP hash mismatch for $Role" }
        $source.Position = 0
        $archive = [IO.Compression.ZipArchive]::new($source, [IO.Compression.ZipArchiveMode]::Read, $true)
        try {
            $required = @('plugin.js', 'plugin.yaml', '__init__.py', 'assistant.py', 'activity.py',
                'turn_changes.py', 'timeline.py', 'agent_receipts.py', 'dashboard/manifest.json',
                'dashboard/plugin_api.py')
            foreach ($name in $required) {
                if (!$archive.GetEntry("hermes-codex-visual/$name")) {
                    throw "Missing $name in the $Role ZIP"
                }
            }
            [IO.Compression.ZipFileExtensions]::ExtractToDirectory($archive, $folder)
        } finally {
            $archive.Dispose()
        }
    } finally {
        $source.Dispose()
    }
    @{ zip = $file.FullName; folder = $package; sha256 = $sha }
}

function Invoke-Logged([string]$Executable, [string[]]$Arguments, [string]$Label, [hashtable]$Variables = @{}) {
    $start = [Diagnostics.ProcessStartInfo]::new($Executable)
    $start.WorkingDirectory = $projectRoot
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    foreach ($key in @($start.Environment.Keys)) {
        if ($key -match '^(HERMES_VISUAL_|GIT_|HCV_GAPS_|HCV_CHAT_STREAM_|HCV_TEST_RUNTIME_|PW_TEST_)' -or
            $key -in @('HERMES_MANAGED_DIR', 'NODE_OPTIONS', 'NODE_PATH', 'PYTHONHOME', 'PYTHONPATH')) {
            [void]$start.Environment.Remove($key)
        }
    }
    foreach ($key in $Variables.Keys) { $start.Environment[$key] = [string]$Variables[$key] }

    $stdoutPath = Join-Path $outputPath "$Label.log"
    $stderrPath = Join-Path $outputPath "$Label.stderr.log"
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    $stdout = $stderr = $null
    try {
        $stdout = [IO.File]::Open($stdoutPath, 'CreateNew', 'Write', 'Read')
        $stderr = [IO.File]::Open($stderrPath, 'CreateNew', 'Write', 'Read')
        if (!$process.Start()) { throw "Could not start $Label" }
        $outCopy = $process.StandardOutput.BaseStream.CopyToAsync($stdout)
        $errCopy = $process.StandardError.BaseStream.CopyToAsync($stderr)
        $process.WaitForExit()
        $outCopy.GetAwaiter().GetResult()
        $errCopy.GetAwaiter().GetResult()
        @{ code = $process.ExitCode; stdout = $stdoutPath; stderr = $stderrPath }
    } finally {
        if ($stderr) { $stderr.Dispose() }
        if ($stdout) { $stdout.Dispose() }
        $process.Dispose()
    }
}

function Read-Runtime([string]$Label) {
    $result = Invoke-Logged $python @('-I', '-B', '-X', 'utf8', $runtimeGuard, '--project', $projectRoot) $Label
    if ($result.code -ne 0) { throw "Test runtime check failed. See $($result.stderr)" }
    Get-Content -Raw -Encoding utf8 -LiteralPath $result.stdout
}

function Assert-TestWindowAvailable {
    try {
        $processes = Get-CimInstance Win32_Process -Filter "Name = 'electron.exe' OR Name = 'Hermes.exe' OR Name = 'node.exe'" -ErrorAction Stop
    } catch {
        throw 'Could not check for another Hermes test window.'
    }
    foreach ($process in $processes) {
        $command = $process.CommandLine
        if (($process.Name -match '^(electron|Hermes)\.exe$' -and $command -match 'isolated-desktop\.cjs') -or
            ($process.Name -eq 'node.exe' -and
                $command -match '@playwright[\\/]test[\\/]cli\.js' -and
                $command -match 'hermes-codex-visual|hermes[\\/]source-archive')) {
            throw "Another Hermes window test is running (PID $($process.ProcessId)). Try again after it exits."
        }
    }
}

try {
    if (!$CandidateZip -and $CandidateSha256) { throw 'CandidateSha256 requires CandidateZip.' }
    if (![IO.Path]::IsPathFullyQualified($Output)) { throw 'Output must be an absolute path.' }
    $outputPath = [IO.Path]::GetFullPath($Output)
    if (Test-Path -LiteralPath $outputPath) { throw "Output already exists: $outputPath" }
    $null = New-Item -Path $outputPath -ItemType Directory

    $packages = @{ reference = Expand-TestPackage $ReferenceZip $ReferenceSha256 'reference' }
    if ($CandidateZip) { $packages.candidate = Expand-TestPackage $CandidateZip $CandidateSha256 'candidate' }

    $python = (Get-Command python -CommandType Application | Select-Object -First 1).Source
    $node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
    $runtimeGuard = Join-Path $projectRoot 'scripts/test_runtime_guard.py'
    $windowTest = Join-Path $PSScriptRoot 'sandbox.spec.mjs'
    $testConfig = Join-Path $PSScriptRoot 'playwright.config.mjs'
    $reporter = Join-Path $PSScriptRoot 'chat-stream-performance-report.mjs'
    $hermesRoot = Join-Path $env:LOCALAPPDATA 'hermes'
    $desktop = Join-Path $hermesRoot 'hermes-agent/apps/desktop'
    $fixtureDesktop = Join-Path $hermesRoot 'source-archive/hermes-agent-main/apps/desktop'
    $electron = Join-Path $desktop 'node_modules/electron/dist/electron.exe'
    $desktopHost = Join-Path $desktop 'dist/electron-main.mjs'
    $runner = Join-Path $fixtureDesktop '../../node_modules/@playwright/test/cli.js'
    foreach ($file in @($runtimeGuard, $windowTest, $testConfig, $reporter, $electron, $desktopHost, $runner)) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing test input: $file" }
    }

    if ((Get-Content -Raw -LiteralPath $windowTest) -notmatch 'HERMES_VISUAL_FOCUS\s*===\s*[''"]chat-stream-performance[''"]') {
        throw 'Chat stream Focus is missing from the window test.'
    }

    $pinJson = Read-Runtime 'runtime-before'
    $pin = ConvertFrom-Json -InputObject $pinJson
    if (!$pin.base_python -or !(Test-Path -LiteralPath $pin.python -PathType Leaf)) {
        throw 'Pinned test Python is missing.'
    }
    $hostSha = Get-Sha256 $desktopHost
    $electronSha = Get-Sha256 $electron

    $order = @('stock', 'reference')
    if ($CandidateZip) { $order += 'candidate' }
    $reverse = $order.Clone()
    [array]::Reverse($reverse)
    $runs = @()
    $runError = $null
    try {
        for ($round = 1; $round -le 2; $round++) {
            $roles = if ($round -eq 1) { $order } else { $reverse }
            foreach ($role in $roles) {
                Assert-TestWindowAvailable
                $label = "$role-$round"
                $variables = @{
                    HERMES_VISUAL_FOCUS = $focus
                    HERMES_VISUAL_MODE = 'baseline'
                    HERMES_VISUAL_GPU = '1'
                    HERMES_VISUAL_EVIDENCE_VERSION = $label
                    HERMES_VISUAL_DESKTOP = $desktop
                    HERMES_VISUAL_FIXTURE_DESKTOP = $fixtureDesktop
                    HERMES_VISUAL_ELECTRON = $electron
                    HERMES_VISUAL_PYTHON = $pin.python
                    HCV_TEST_RUNTIME_AUDIT_MODE = 'pinned'
                    HCV_TEST_RUNTIME_BASE_PYTHON = $pin.base_python
                    PYTHONDONTWRITEBYTECODE = '1'
                    HCV_CHAT_STREAM_SAMPLES = $Samples
                    HCV_CHAT_STREAM_OUTPUT = $outputPath
                }
                $archiveSha = $null
                if ($role -ne 'stock') {
                    $package = $packages[$role]
                    $archiveSha = $package.sha256
                    $variables.HERMES_VISUAL_MODE = 'candidate'
                    $variables.HERMES_VISUAL_TIMELINE_PACKAGE = $package.folder
                    $variables.HERMES_VISUAL_FIXTURE_PLUGIN = Join-Path $package.folder 'plugin.js'
                    $variables.HCV_CHAT_STREAM_ARCHIVE_SHA = $archiveSha
                }
                Write-Host "Running $label"
                $result = Invoke-Logged $node @($runner, 'test', '--config', $testConfig) $label $variables
                if ($result.code -ne 0) {
                    throw "Test $label exited with code $($result.code). See $($result.stdout) and $($result.stderr)"
                }
                $resultName = "$label-$focus.json"
                if (!(Test-Path -LiteralPath (Join-Path $outputPath $resultName) -PathType Leaf)) {
                    throw "Test $label did not produce $resultName. See $($result.stdout)"
                }
                $runs += @{ role = $role; file = $resultName; archiveSha256 = $archiveSha }
            }
        }
    } catch {
        $runError = $_
    }

    if ((Read-Runtime 'runtime-after') -cne $pinJson) { throw 'Test runtime changed during the series.' }
    if ((Get-Sha256 $desktopHost) -ne $hostSha -or (Get-Sha256 $electron) -ne $electronSha) {
        throw 'Hermes Desktop changed during the series.'
    }
    foreach ($package in $packages.Values) {
        if ((Get-Sha256 $package.zip) -ne $package.sha256) { throw "ZIP changed during the series: $($package.zip)" }
    }
    if ($runError) { throw $runError }

    $pendingSuite = Join-Path $outputPath 'suite.pending.json'
    @{ schema = 1; samplesPerRun = $Samples; runtime = $pin; electronSha256 = $electronSha; runs = $runs } |
        ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $pendingSuite -Encoding utf8NoBOM
    $comparison = Invoke-Logged $node @($reporter, $pendingSuite) 'comparison'
    $report = Get-Content -Raw -Encoding utf8 -LiteralPath $comparison.stdout | ConvertFrom-Json
    $expectedExit = if ($report.status -in @('baseline-recorded', 'diagnostic', 'pass')) { 0 }
        elseif ($report.status -in @('regression', 'recheck', 'behavior-failed', 'baseline-needs-fix')) { 1 } else { 2 }
    if ($report.schema -ne 1 -or $expectedExit -eq 2 -or $comparison.code -ne $expectedExit) {
        throw "The series could not be compared. See $($comparison.stdout) and $($comparison.stderr)"
    }
    Move-Item -LiteralPath $pendingSuite -Destination (Join-Path $outputPath 'suite.json')
    Copy-Item -LiteralPath $comparison.stdout -Destination (Join-Path $outputPath 'comparison.json')
    Write-Host "Comparison status $($report.status). Results in $outputPath"
    exit $comparison.code
} catch {
    Write-Error -ErrorAction Continue $_
    exit 2
}
