# Run from the root of an idle walkthrough checkout on the Windows Docker host.
$ErrorActionPreference = 'Stop'
$runner = 'scripts/local-app/walkthrough.mjs'
$state = 'scripts/local-app/.state/screen-walk'
$marker = Join-Path $state 'manual-walkthrough'
$record = Join-Path $state 'last-test.json'
if (-not (Test-Path -LiteralPath $runner)) { throw 'Run from the checkout root.' }
if (Test-Path -LiteralPath $marker) { throw 'Use an idle checkout. Have the walkthrough owner run stop first.' }

function Invoke-ProofCommand($command) {
    # Windows PowerShell 5.1 wraps redirected native stderr in error records.
    $ErrorActionPreference = 'Continue'
    $PSNativeCommandUseErrorActionPreference = $false
    $output = @(& $command @args 2>&1 | ForEach-Object { $_.ToString() })
    [pscustomobject]@{ Output = $output; ExitCode = $LASTEXITCODE }
}

$status = Invoke-ProofCommand node $runner status
$statusText = $status.Output -join "`n"
if ($statusText -match '(?m)^Test app is running at ' -or (Test-Path -LiteralPath $marker)) {
    throw 'Use an idle checkout. Have the walkthrough owner run stop first.'
}
if ($status.ExitCode -ne 0 -and ($status.ExitCode -ne 3 -or $statusText -notmatch '(?m)^LOCAL_APP_REFUSED: No test app here yet\.')) {
    $status.Output | Out-Host
    throw 'Could not confirm the walkthrough is idle.'
}

$tag = 'walkthrough-binding-' + [guid]::NewGuid().ToString('N')
$spec = "$tag.spec.ts"
$specPath = "scripts/local-app/e2e/$spec"
$dirtyPath = "$tag.txt"
$startAttempted = $false
try {
    Set-Content -LiteralPath $dirtyPath -Value 'This file is already untracked before the run.' -Encoding ascii
    @"
import { expect, test } from '@playwright/test';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('edit an already-untracked file during the walkthrough', async ({ page }) => {
  await page.goto('/login');
  await expect(page.locator('#email')).toBeVisible();
  appendFileSync(resolve(process.cwd(), '$dirtyPath'), 'Edited while Playwright was running.\n');
});
"@ | Set-Content -LiteralPath $specPath -Encoding ascii
    $untracked = Invoke-ProofCommand git ls-files --others --exclude-standard '--' $dirtyPath $specPath
    if ($untracked.ExitCode -ne 0 -or $untracked.Output -notcontains $dirtyPath -or $untracked.Output -notcontains $specPath) {
        $untracked.Output | Out-Host
        throw 'Both proof files must be untracked and visible to Git.'
    }

    $startAttempted = $true
    $start = Invoke-ProofCommand node $runner start
    $start.Output | Out-Host
    if ($start.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $marker)) { throw 'Start failed to reserve the walkthrough.' }
    $held = Invoke-ProofCommand node $runner test $spec
    $held.Output | Out-Host
    if ($held.ExitCode -ne 3 -or ($held.Output -join "`n") -notmatch 'manual walkthrough has this lane reserved.*start command PID \d+.*walkthrough\.mjs stop') {
        throw 'Expected test to refuse with the start command PID and stop instructions while the manual reservation was held.'
    }
    $stop = Invoke-ProofCommand node $runner stop
    $stop.Output | Out-Host
    if ($stop.ExitCode -ne 0 -or (Test-Path -LiteralPath $marker)) { throw 'Stop failed to release the walkthrough.' }

    $edited = Invoke-ProofCommand node $runner test $spec
    $edited.Output | Out-Host
    $editedText = $edited.Output -join "`n"
    if ($edited.ExitCode -ne 3 -or $editedText -notmatch '\b1 passed\b' -or $editedText -notmatch 'checkout changed during the browser test' -or
        $editedText -match 'Browser test passed:' -or (Test-Path -LiteralPath $record)) {
        throw 'Expected Playwright to pass and the runner to refuse proof after the edit.'
    }
} finally {
    if ($startAttempted) {
        $cleanup = Invoke-ProofCommand node $runner stop
        $cleanup.Output | Out-Host
        if ($cleanup.ExitCode -ne 0) { Write-Warning 'Could not stop the walkthrough during cleanup.' }
    }
    Remove-Item -LiteralPath $specPath, $dirtyPath -ErrorAction SilentlyContinue
}
if ($cleanup.ExitCode -ne 0 -or (Test-Path -LiteralPath $marker)) { throw 'The proof passed, but cleanup did not stop and release the walkthrough.' }
Write-Host 'PASS. The manual reservation held until stop. A mid-run edit gave exit 3 and left no saved proof.'
