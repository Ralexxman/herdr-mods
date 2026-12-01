param(
  [ValidateSet("status", "enable", "disable", "elevated-enable", "elevated-disable")]
  [string]$Action = "status",
  [string]$ResultPath = "",
  [string]$JobPath = "",
  [string]$User = $env:USERNAME
)

$ErrorActionPreference = "Stop"
$ScriptSelf = $PSCommandPath
$RuleName = "Herdr Tailscale SSH (TCP-In)"
$StateDir = Join-Path $env:LOCALAPPDATA "Herdr"
$DefaultResultPath = Join-Path $StateDir "tailscale-host-result.json"
$DefaultJobPath = Join-Path $StateDir "tailscale-host-job.json"
if (-not $ResultPath) { $ResultPath = $DefaultResultPath }
if (-not $JobPath) { $JobPath = $DefaultJobPath }
$CfgPath = Join-Path $env:ProgramData "ssh\sshd_config"
# Shown before login to tailnet peers, so another Herdr learns which account to use (Tailscale names the PC, not the user).
$BannerPath = Join-Path $env:ProgramData "ssh\herdr-banner.txt"
$BannerLine = "Banner " + ($BannerPath -replace '\\', '/')

function Test-HerdrBanner {
  try {
    $text = Get-Content -LiteralPath $BannerPath -Raw -ErrorAction Stop
    $cfg = Get-Content -LiteralPath $CfgPath -ErrorAction Stop
    return ($text -match "herdr-user=$([regex]::Escape($env:USERNAME))\b") -and [bool]($cfg | Where-Object { $_.Trim() -eq $BannerLine })
  } catch { return $false }
}

function Set-HerdrBanner {
  "herdr-user=$User`r`n" | Set-Content -LiteralPath $BannerPath -Encoding ASCII
  $lines = @(Get-Content -LiteralPath $CfgPath)
  if ($lines | Where-Object { $_.Trim() -eq $BannerLine }) { return $false }
  $kept = $lines | Where-Object { $_ -notmatch '^\s*Banner\s' }
  # Global options must come before any Match block, so the line goes first.
  # No BOM: sshd would read it as part of the first option name.
  [System.IO.File]::WriteAllText($CfgPath, ((@($BannerLine) + $kept) -join "`r`n") + "`r`n")
  return $true
}

function Find-SshdPath {
  $candidates = @(
    (Join-Path $env:ProgramFiles "OpenSSH\sshd.exe"),
    (Join-Path $env:WINDIR "System32\OpenSSH\sshd.exe")
  )
  foreach ($p in $candidates) {
    if ($p -and (Test-Path -LiteralPath $p)) { return $p }
  }
  $cmd = Get-Command sshd.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

function Find-WingetPath {
  $cmd = Get-Command winget.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $p = Join-Path $env:LOCALAPPDATA "Microsoft\WindowsApps\winget.exe"
  if (Test-Path -LiteralPath $p) { return $p }
  return $null
}

function Find-HcPath {
  $cmd = Get-Command hc.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA "Programs\herdr-core\hc.exe"),
    (Join-Path $env:USERPROFILE ".cargo\bin\hc.exe"),
    "C:\Program Files\herdr-core\hc.exe"
  )
  foreach ($c in $candidates) {
    if (Test-Path -LiteralPath $c) { return $c }
  }
  return $null
}

function Test-SshdConfigHasAdminTrap([string]$Content) {
  if (-not $Content) { return $false }
  $lines = $Content -split "`r?`n"
  $inAdminMatch = $false
  foreach ($line in $lines) {
    $trim = $line.Trim()
    if (-not $trim -or $trim.StartsWith("#")) { continue }
    if ($trim -match '^(?i)Match\s+(.+)$') {
      $inAdminMatch = ($Matches[1] -match '(?i)\bGroup\s+administrators\b')
      continue
    }
    if ($inAdminMatch -and $trim -match '(?i)^AuthorizedKeysFile\s+.*administrators_authorized_keys') {
      return $true
    }
  }
  return $false
}

function Disable-SshdConfigAdminTrap([string]$Content) {
  $lines = $Content -split "`r?`n"
  $out = New-Object System.Collections.Generic.List[string]
  $inAdminMatch = $false
  $changed = $false
  foreach ($line in $lines) {
    $trim = $line.Trim()
    if ($trim -and -not $trim.StartsWith("#") -and $trim -match '^(?i)Match\s+(.+)$') {
      if ($Matches[1] -match '(?i)\bGroup\s+administrators\b') {
        $inAdminMatch = $true
        $out.Add("# $line")
        $changed = $true
        continue
      }
      $inAdminMatch = $false
    }
    if ($inAdminMatch) {
      if ($trim -and -not $trim.StartsWith("#") -and $trim -match '(?i)^AuthorizedKeysFile\s+') {
        $out.Add("# $line")
        $changed = $true
        continue
      }
      if ($trim -and -not $trim.StartsWith("#")) {
        $inAdminMatch = $false
      }
    }
    $out.Add($line)
  }
  return @{
    Changed = $changed
    Content = ($out -join "`r`n")
  }
}

function Get-FirewallStatusFast {
  $fwTailscale = $false
  $fwBroad = $false
  $regPath = "HKLM:\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules"
  try {
    $key = Get-Item -LiteralPath $regPath -ErrorAction Stop
    foreach ($valName in $key.GetValueNames()) {
      $raw = $key.GetValue($valName)
      if ($raw -isnot [string]) { continue }
      if ($raw -notmatch 'Action=Allow' -or $raw -notmatch 'Active=TRUE' -or $raw -notmatch 'Dir=In' -or $raw -notmatch 'LPort=22(\||$)') { continue }
      if ($raw -match 'RA4=100\.64\.0\.0/255\.192\.0\.0' -or $valName -eq $RuleName -or $raw -match [regex]::Escape("Name=$RuleName")) {
        $fwTailscale = $true
      } elseif ($raw -notmatch 'RA4=' -and $raw -notmatch 'RA6=') {
        $fwBroad = $true
      }
    }
  } catch {}
  return @{
    Tailscale = $fwTailscale
    Broad = $fwBroad
  }
}

function Get-JobState {
  $installing = $false
  $stage = $null
  $lastError = $null

  if (Test-Path -LiteralPath $JobPath) {
    try {
      $job = Get-Content -LiteralPath $JobPath -Raw | ConvertFrom-Json
      if ($job.pid) {
        $proc = Get-Process -Id ([int]$job.pid) -ErrorAction SilentlyContinue
        if ($proc) {
          $installing = $true
          $stage = $job.stage
        } else {
          Remove-Item -LiteralPath $JobPath -Force -ErrorAction SilentlyContinue
        }
      }
    } catch {}
  }

  if (-not $installing -and (Test-Path -LiteralPath $ResultPath)) {
    try {
      $res = Get-Content -LiteralPath $ResultPath -Raw | ConvertFrom-Json
      if ($res -and ($res.ok -eq $false) -and $res.error) {
        $lastError = [string]$res.error
      }
    } catch {}
  }

  return @{
    Installing = $installing
    Stage = $stage
    Error = $lastError
  }
}

function Get-TailscaleSshStatus {
  $sshdPath = Find-SshdPath
  $svc = Get-Service -Name sshd -ErrorAction SilentlyContinue
  $sshdInstalled = [bool]($sshdPath -or $svc)
  $sshdRunning = [bool]($svc -and $svc.Status -eq "Running")
  $sshdStartType = if ($svc) { $svc.StartType.ToString() } else { $null }

  $port22 = $false
  try {
    $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    foreach ($ep in $listeners) {
      if ($ep.Port -eq 22) { $port22 = $true; break }
    }
  } catch {}

  $fw = Get-FirewallStatusFast

  $isAdminGroup = $false
  try {
    $groupsCsv = (whoami /groups /fo csv 2>$null) -join "`n"
    $isAdminGroup = $groupsCsv -match 'S-1-5-32-544'
  } catch {}

  $cfgPath = Join-Path $env:ProgramData "ssh\sshd_config"
  $adminTrap = $false
  if ($isAdminGroup -and (Test-Path -LiteralPath $cfgPath)) {
    try {
      $cfgRaw = Get-Content -LiteralPath $cfgPath -Raw
      $adminTrap = Test-SshdConfigHasAdminTrap $cfgRaw
    } catch {}
  }

  $hcPath = Find-HcPath
  $jobState = Get-JobState
  if (-not $sshdInstalled -and -not $jobState.Installing) {
    $dism = Get-Process -Name DismHost -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($dism) {
      $jobState.Installing = $true
      $jobState.Stage = "installing_openssh"
    }
  }

  return [ordered]@{
    user = $env:USERNAME
    isAdminGroup = $isAdminGroup
    sshdInstalled = $sshdInstalled
    sshdPath = $sshdPath
    sshdRunning = $sshdRunning
    sshdStartType = $sshdStartType
    port22Listening = $port22
    firewallTailscale = $fw.Tailscale
    firewallBroad = $fw.Broad
    adminAuthKeysTrap = $adminTrap
    bannerOk = Test-HerdrBanner
    hcAvailable = [bool]$hcPath
    hcPath = $hcPath
    installing = $jobState.Installing
    installStage = $jobState.Stage
    installError = $jobState.Error
  }
}

function Write-Result([hashtable]$Obj) {
  $dir = Split-Path -Parent $ResultPath
  if ($dir -and -not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
  }
  ($Obj | ConvertTo-Json -Compress) | Set-Content -LiteralPath $ResultPath -Encoding UTF8
}

function Write-Job([string]$Stage) {
  $dir = Split-Path -Parent $JobPath
  if ($dir -and -not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
  }
  (@{ pid = $PID; stage = $Stage } | ConvertTo-Json -Compress) | Set-Content -LiteralPath $JobPath -Encoding UTF8
}

function Invoke-ElevatedAction([string]$SubAction, [int]$FastWaitMs = 20000) {
  $job = Get-JobState
  if ($job.Installing) {
    return @{ ok = $true; pending = $true; stage = $job.Stage }
  }

  $dir = Split-Path -Parent $ResultPath
  if ($dir -and -not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
  }
  if (Test-Path -LiteralPath $ResultPath) { Remove-Item -LiteralPath $ResultPath -Force -ErrorAction SilentlyContinue }

  if (-not $ScriptSelf) {
    return @{ ok = $false; error = "Internal error: script path is empty." }
  }

  $q = { param([string]$s) '"' + ($s -replace '"', '\"') + '"' }
  $psArgs = @(
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy", "Bypass",
    "-File", (& $q $ScriptSelf),
    "-Action", $SubAction,
    "-ResultPath", (& $q $ResultPath),
    "-JobPath", (& $q $JobPath),
    "-User", (& $q $env:USERNAME)
  )

  try {
    $proc = Start-Process -FilePath "powershell.exe" -ArgumentList $psArgs -Verb RunAs -WindowStyle Hidden -PassThru
  } catch {
    $native = $null
    if ($_.Exception -and $_.Exception.PSObject.Properties["NativeErrorCode"]) {
      $native = $_.Exception.NativeErrorCode
    }
    if ($native -eq 1223) {
      return @{ ok = $false; error = "Administrator permission prompt (UAC) was canceled." }
    }
    return @{
      ok = $false
      error = "Failed to elevate setup script: $($_.Exception.Message)"
    }
  }

  $elapsed = 0
  while (-not $proc.HasExited -and $elapsed -lt $FastWaitMs) {
    Start-Sleep -Milliseconds 400
    $elapsed += 400
  }

  if (-not $proc.HasExited) {
    return @{
      ok = $true
      pending = $true
      pid = $proc.Id
    }
  }

  if (Test-Path -LiteralPath $ResultPath) {
    try {
      return (Get-Content -LiteralPath $ResultPath -Raw | ConvertFrom-Json)
    } catch {}
  }

  return @{
    ok = ($proc.ExitCode -eq 0)
    error = if ($proc.ExitCode -eq 0) { $null } else { "Setup script exited with code $($proc.ExitCode)." }
  }
}

function Enable-TailscaleSsh {
  try {
    Write-Job "installing_openssh"
    if (-not (Find-SshdPath) -or -not (Get-Service -Name sshd -ErrorAction SilentlyContinue)) {
      $installErr = $null

      $winget = Find-WingetPath
      if ($winget -and -not (Find-SshdPath)) {
        try {
          & $winget install --id Microsoft.OpenSSH.Preview --exact --silent --accept-package-agreements --accept-source-agreements 2>&1 | Out-Null
        } catch {
          $installErr = $_.Exception.Message
        }
      }

      if ((Find-SshdPath) -and -not (Get-Service -Name sshd -ErrorAction SilentlyContinue)) {
        $sshdExe = Find-SshdPath
        $installPs = Join-Path (Split-Path -Parent $sshdExe) "install-sshd.ps1"
        if (Test-Path -LiteralPath $installPs) {
          & $installPs | Out-Null
        }
      }

      if (-not (Find-SshdPath)) {
        try {
          $res = Add-WindowsCapability -Online -Name "OpenSSH.Server~~~~0.0.1.0" -ErrorAction Stop
          if ($res.RestartNeeded) { throw "Windows needs a reboot to finish installing OpenSSH.Server." }
        } catch {
          $installErr = if ($installErr) { "$installErr; DISM: $($_.Exception.Message)" } else { $_.Exception.Message }
        }
      }

      if (-not (Find-SshdPath)) {
        throw "Failed to install OpenSSH Server: $installErr"
      }
    }

    Write-Job "configuring"
    Set-Service -Name sshd -StartupType Automatic
    $svc = Get-Service -Name sshd
    if ($svc.Status -ne "Running") {
      Start-Service -Name sshd
    }

    if (Test-Path -LiteralPath $CfgPath) {
      $raw = Get-Content -LiteralPath $CfgPath -Raw
      $patched = Disable-SshdConfigAdminTrap $raw
      if ($patched.Changed) {
        $patched.Content | Set-Content -LiteralPath $CfgPath -Encoding UTF8
      }
      if ((Set-HerdrBanner) -or $patched.Changed) {
        Restart-Service -Name sshd
      }
    }

    $existing = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
    if ($existing) {
      $existing | Set-NetFirewallRule -Enabled True -Action Allow -Direction Inbound -Profile Any -RemoteAddress @("100.64.0.0/10", "fd7a:115c:a1e0::/48") | Out-Null
    } else {
      New-NetFirewallRule -Name $RuleName -DisplayName $RuleName -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 -Profile Any -RemoteAddress @("100.64.0.0/10", "fd7a:115c:a1e0::/48") | Out-Null
    }

    Write-Result @{ ok = $true }
  } catch {
    Write-Result @{ ok = $false; error = $_.Exception.Message }
    exit 1
  } finally {
    Remove-Item -LiteralPath $JobPath -Force -ErrorAction SilentlyContinue
  }
}

function Disable-TailscaleSsh {
  try {
    Write-Job "disabling"
    Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    $svc = Get-Service -Name sshd -ErrorAction SilentlyContinue
    if ($svc) {
      if ($svc.Status -eq "Running") { Stop-Service -Name sshd -Force }
      Set-Service -Name sshd -StartupType Disabled
    }
    Write-Result @{ ok = $true }
  } catch {
    Write-Result @{ ok = $false; error = $_.Exception.Message }
    exit 1
  } finally {
    Remove-Item -LiteralPath $JobPath -Force -ErrorAction SilentlyContinue
  }
}

switch ($Action) {
  "status" {
    (Get-TailscaleSshStatus) | ConvertTo-Json -Compress
  }
  "enable" {
    if (Test-Path -LiteralPath $ResultPath) { Remove-Item -LiteralPath $ResultPath -Force -ErrorAction SilentlyContinue }
    (Invoke-ElevatedAction "elevated-enable" 20000) | ConvertTo-Json -Compress
  }
  "disable" {
    if (Test-Path -LiteralPath $ResultPath) { Remove-Item -LiteralPath $ResultPath -Force -ErrorAction SilentlyContinue }
    (Invoke-ElevatedAction "elevated-disable" 15000) | ConvertTo-Json -Compress
  }
  "elevated-enable" { Enable-TailscaleSsh }
  "elevated-disable" { Disable-TailscaleSsh }
}
