param([string]$Target)
$err = Join-Path $env:TEMP "herdr-tsprobe.err"
$out = Join-Path $env:TEMP "herdr-tsprobe.out"
$p = Start-Process tailscale -ArgumentList 'ssh', $Target, 'true' -NoNewWindow -PassThru -RedirectStandardError $err -RedirectStandardOutput $out
# Without reading Handle first, ExitCode stays empty for a process that already exited.
$null = $p.Handle
if (-not $p.WaitForExit(8000)) { $p.Kill(); $code = 124 } else { $code = $p.ExitCode }
Get-Content $err -ErrorAction SilentlyContinue
"exit=$code"
