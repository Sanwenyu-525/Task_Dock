# Verify the real Win32 desktop before probing or changing any windows.
$python = (Get-Command python -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
& $python (Join-Path $PSScriptRoot 'isolated_desktop.py') --check
if ($LASTEXITCODE -ne 0) {
    throw 'ENVIRONMENT BLOCKED: run the driver via python scripts/acceptance/isolated_desktop.py -- pwsh -File <script>'
}
