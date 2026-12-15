# Installs the Plenum headless client on Windows (docs/headless.md). In PowerShell:
#
#   irm https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/install-headless.ps1 | iex
#
# Puts the app in %LOCALAPPDATA%\Programs\plenum, the command "plenum" in its bin folder (added to the PATH of
# the user) and a scheduled task "Plenum" that starts Plenum without a window when the user logs in. Needs no
# admin rights. Running it again updates Plenum. Accounts and sign-ins stay in %APPDATA%\Plenum.
#
# Environment:
#   PLENUM_PACKAGE      file or URL of a ZIP to install instead of the newest release on GitHub
#   PLENUM_HOME         where the app and the command go (default %LOCALAPPDATA%\Programs\plenum)
#   PLENUM_NO_SERVICE   1: no scheduled task, start Plenum yourself with "plenum serve"
#
# The file stays ASCII: Windows PowerShell 5.1 reads scripts without a byte order mark as ANSI, and it takes
# typographic quotes for real ones. German messages write umlauts as HTML entities.

function Install-PlenumHeadless {
  Set-StrictMode -Version 3
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $Repo = 'TimSchulzRC/plenum'
  $Raw = "https://raw.githubusercontent.com/$Repo/main/scripts"
  $TaskName = 'Plenum'
  # First line of the marker file, second line of the command, description of the task. Uninstall and later
  # installs touch only what carries them.
  $MarkHome = 'Plenum headless client, installed by install-headless.ps1'
  $MarkCommand = 'REM Command "plenum" for the Plenum headless client, written by install-headless.ps1.'
  $MarkTask = 'Plenum headless client, installed by install-headless.ps1'
  $De = [Globalization.CultureInfo]::CurrentUICulture.TwoLetterISOLanguageName -eq 'de'

  # PowerShell does not tell $De from $de, so the parameters have other names
  function Say([string]$german, [string]$english) {
    if ($De) { Write-Host ([Net.WebUtility]::HtmlDecode($german)) } else { Write-Host $english }
  }
  function Fail([string]$german, [string]$english) {
    if ($De) { throw [Net.WebUtility]::HtmlDecode($german) } else { throw $english }
  }

  # Windows Defender and the indexer hold new files for a moment
  function Retry([scriptblock]$action) {
    for ($i = 1; ; $i++) {
      try { & $action; return } catch { if ($i -ge 20) { throw } ; Start-Sleep -Milliseconds 500 }
    }
  }
  function Remove-Folder([string]$path) {
    if (Test-Path -LiteralPath $path) { Retry { Remove-Item -LiteralPath $path -Recurse -Force } }
  }

  function Get-OurTask {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -eq '\' }
    if ($task -and $task.Description -eq $MarkTask) { return $task }
    return $null
  }

  function Test-OurCommand {
    if (-not (Test-Path -LiteralPath $Command)) { return $false }
    $lines = @(Get-Content -LiteralPath $Command -TotalCount 2)
    return ($lines.Count -ge 2 -and $lines[1] -eq $MarkCommand)
  }

  # Runs the command line of the app in a folder and returns its exit code, -1 after the timeout
  function Invoke-AppCli([string]$app, [string[]]$cliArgs, [int]$timeoutMs, [hashtable]$extraEnv) {
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = Join-Path $app 'Plenum.exe'
    $all = @((Join-Path $app 'resources\app.asar\out\cli\cli.js')) + $cliArgs
    $psi.Arguments = ($all | ForEach-Object { '"' + $_ + '"' }) -join ' '
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1'
    if ($extraEnv) { foreach ($k in $extraEnv.Keys) { $psi.EnvironmentVariables[$k] = $extraEnv[$k] } }
    $p = [Diagnostics.Process]::Start($psi)
    $p.StandardInput.Close()
    $null = $p.StandardOutput.ReadToEndAsync()
    $null = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit($timeoutMs)) {
      & taskkill.exe /PID $p.Id /T /F 2>&1 | Out-Null
      return -1
    }
    $p.WaitForExit()
    return $p.ExitCode
  }

  # Up to a minute. Each "plenum status" gets at most 5 seconds: a server that accepts the connection and then
  # hangs must not stretch the wait.
  function Wait-ForServer([string]$app, [hashtable]$extraEnv, [Diagnostics.Process]$process) {
    $end = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $end) {
      if ($process -and $process.HasExited) { return $false }
      if ((Invoke-AppCli $app @('status') 5000 $extraEnv) -eq 0) { return $true }
      Start-Sleep -Seconds 1
    }
    return $false
  }

  # Plenum processes from this installation, also a "plenum serve" in a console. PowerShell unrolls the list
  # when a function returns it, so callers wrap the call in @().
  function Get-OurProcesses {
    @(Get-Process -Name Plenum -ErrorAction SilentlyContinue | Where-Object {
        $path = $null
        try { $path = $_.Path } catch { }
        $path -and ($path.StartsWith($AppDir + '\', 'OrdinalIgnoreCase') -or $path.StartsWith($OldDir + '\', 'OrdinalIgnoreCase'))
      })
  }

  function Stop-Plenum {
    if (Get-OurTask) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }
    foreach ($p in Get-OurProcesses) { & taskkill.exe /PID $p.Id /T /F 2>&1 | Out-Null }
    $end = (Get-Date).AddSeconds(15)
    while (@(Get-OurProcesses).Count -gt 0 -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 500 }
  }

  function Register-PlenumTask {
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $action = New-ScheduledTaskAction -Execute (Join-Path $AppDir 'Plenum.exe') -Argument '--headless' -WorkingDirectory $AppDir
    # Only at the logon of this user: a task for any user would need admin rights
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    # No time limit (the default ends a task after three days), start again after a crash
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
      -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
      -Description $MarkTask -Force | Out-Null
  }

  # cmd reads a batch file line by line while it runs. Update and uninstall replace or delete this file, so they
  # first end the batch with "(goto)" and then run the rest of the block, which cmd has already read. The
  # scripts they start find the folder of the installation from their own path.
  function Write-Command {
    New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
    $lines = @(
      '@echo off',
      $MarkCommand,
      'REM Every update writes it again.',
      'setlocal',
      'if /i "%~1"=="serve" (',
      '  "%~dp0..\app\Plenum.exe" --headless',
      '  exit /b',
      ')',
      'if /i "%~1"=="update" (',
      '  (goto) 2>nul & powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\update.ps1"',
      ')',
      'if /i "%~1"=="uninstall" (',
      '  (goto) 2>nul & powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\uninstall.ps1"',
      ')',
      'set ELECTRON_RUN_AS_NODE=1',
      '"%~dp0..\app\Plenum.exe" "%~dp0..\app\resources\app.asar\out\cli\cli.js" %*'
    )
    $tmp = Join-Path $BinDir '.plenum.cmd.new'
    [IO.File]::WriteAllText($tmp, ($lines -join "`r`n") + "`r`n", [Text.Encoding]::ASCII)
    Move-Item -LiteralPath $tmp -Destination $Command -Force

    # "plenum update": the newest install script for the folder of this installation, with or without a service
    $noService = ''
    if ($env:PLENUM_NO_SERVICE) { $noService = "`$env:PLENUM_NO_SERVICE = '1'" }
    $update = @(
      '# "plenum update" for the Plenum headless client, written by install-headless.ps1. Every update writes it again.',
      '$ErrorActionPreference = ''Stop''',
      '[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12',
      '$env:PLENUM_HOME = $PSScriptRoot',
      $noService,
      '$file = Join-Path ([IO.Path]::GetTempPath()) (''plenum-install-'' + [guid]::NewGuid().ToString(''N'') + ''.ps1'')',
      "try { Invoke-WebRequest -UseBasicParsing -Uri '$Raw/install-headless.ps1' -OutFile `$file } catch { Write-Host `$_.Exception.Message -ForegroundColor Red; exit 1 }",
      '$LASTEXITCODE = 0',
      'try { & $file } finally { Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue }',
      'exit $LASTEXITCODE'
    )
    [IO.File]::WriteAllText((Join-Path $Root 'update.ps1'), (($update | Where-Object { $_ -ne '' }) -join "`r`n") + "`r`n", [Text.Encoding]::ASCII)
  }

  function Copy-Uninstaller {
    $target = Join-Path $Root 'uninstall.ps1'
    if ($PSScriptRoot -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'uninstall-headless.ps1'))) {
      Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'uninstall-headless.ps1') -Destination $target -Force
      return
    }
    try {
      Invoke-WebRequest -UseBasicParsing -Uri "$Raw/uninstall-headless.ps1" -OutFile $target
    } catch {
      Say 'Das Skript zum Entfernen lie&szlig; sich nicht laden, &bdquo;plenum uninstall&ldquo; geht deshalb nicht.' `
        'Could not download the uninstall script, so "plenum uninstall" will not work.'
    }
  }

  # Same check as the installer of Deno: a folder in the PATH of the user, also for this session
  function Add-ToPath {
    $path = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not $path) { $path = '' }
    $parts = $path.Split(';') | Where-Object { $_ -ne '' }
    if ($parts | Where-Object { $_.TrimEnd('\') -ieq $BinDir }) { return }
    [Environment]::SetEnvironmentVariable('Path', (@($parts) + $BinDir) -join ';', 'User')
    $env:Path = "$env:Path;$BinDir"
    Say "$BinDir steht jetzt im PATH. Neue Konsolen finden &bdquo;plenum&ldquo;." "$BinDir is now in your PATH. New consoles find `"plenum`"."
  }

  # Newest Windows build on GitHub, nightlies included
  function Get-Release {
    try {
      $releases = Invoke-RestMethod -UseBasicParsing -Headers @{ Accept = 'application/vnd.github+json' } -Uri "https://api.github.com/repos/$Repo/releases?per_page=20"
    } catch {
      Fail 'GitHub ist nicht erreichbar.' 'Cannot reach GitHub.'
    }
    foreach ($r in $releases) {
      if ($r.draft) { continue }
      $zip = @($r.assets | Where-Object { $_.name -match '^Plenum-.+-win-x64\.zip$' }) | Select-Object -First 1
      if (-not $zip) { continue }
      $sums = @($r.assets | Where-Object { $_.name -eq 'SHA256SUMS.txt' }) | Select-Object -First 1
      return @{ Zip = $zip; Sums = $sums }
    }
    return $null
  }

  function Get-Package([string]$file) {
    if ($env:PLENUM_PACKAGE) {
      if ($env:PLENUM_PACKAGE -match '^https?://') {
        try { Invoke-WebRequest -UseBasicParsing -Uri $env:PLENUM_PACKAGE -OutFile $file } catch { Fail 'Download fehlgeschlagen.' 'Download failed.' }
      } else {
        Copy-Item -LiteralPath $env:PLENUM_PACKAGE -Destination $file
      }
      return
    }
    $release = Get-Release
    if (-not $release) { Fail 'Auf GitHub gibt es noch keine Version f&uuml;r Windows.' 'There is no Windows build on GitHub yet.' }
    $name = $release.Zip.name
    Say "Lade $name &hellip;" "Downloading $name..."
    try { Invoke-WebRequest -UseBasicParsing -Uri $release.Zip.browser_download_url -OutFile $file } catch { Fail 'Download fehlgeschlagen.' 'Download failed.' }
    if (-not $release.Sums) { Fail "F&uuml;r $name gibt es keine Pr&uuml;fsumme." "There is no checksum for $name." }
    $sumsFile = Join-Path $Stage 'SHA256SUMS.txt'
    try { Invoke-WebRequest -UseBasicParsing -Uri $release.Sums.browser_download_url -OutFile $sumsFile } catch { Fail 'Download fehlgeschlagen.' 'Download failed.' }
    $expected = $null
    foreach ($line in Get-Content -LiteralPath $sumsFile) {
      if ($line.Trim() -match '^([0-9a-fA-F]{64})\s+\*?(.+)$' -and $Matches[2] -eq $name) { $expected = $Matches[1].ToLower() }
    }
    if (-not $expected) { Fail "F&uuml;r $name gibt es keine Pr&uuml;fsumme." "There is no checksum for $name." }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLower() -ne $expected) {
      Fail "Die Pr&uuml;fsumme von $name stimmt nicht." "The checksum of $name does not match."
    }
  }

  # Starts the new version once with an empty data folder and an MCP port of its own, so a running Plenum keeps
  # running and no account signs in. Only a version that answers "plenum status" replaces the old one. Usage
  # data stays off, whatever the installed Plenum has set.
  function Test-NewVersion([string]$app) {
    $dir = Join-Path ([IO.Path]::GetTempPath()) ('plenum-probe-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $State.ProbeDir = $dir
    New-Item -ItemType Directory -Path $dir | Out-Null
    $utf8 = New-Object Text.UTF8Encoding $false
    [IO.File]::WriteAllText((Join-Path $dir 'mcp.json'), "{`"port`": $(Get-Random -Minimum 40000 -Maximum 60000)}`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $dir 'settings.json'), "{`"usageData`": false}`n", $utf8)
    $probeEnv = @{ PLENUM_USER_DATA_DIR = $dir }
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = Join-Path $app 'Plenum.exe'
    $psi.Arguments = '--headless'
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.EnvironmentVariables['PLENUM_USER_DATA_DIR'] = $dir
    # Keeps the output of the probe out of this console
    $psi.EnvironmentVariables['ELECTRON_NO_ATTACH_CONSOLE'] = '1'
    $State.Probe = [Diagnostics.Process]::Start($psi)
    $ok = Wait-ForServer $app $probeEnv $State.Probe
    Stop-Probe
    if (-not $ok) {
      $log = Join-Path $dir 'logs\main.log'
      if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 5 | Write-Host }
    }
    try { Remove-Folder $dir } catch { }
    $State.ProbeDir = $null
    return $ok
  }

  function Stop-Probe {
    $p = $State.Probe
    if (-not $p) { return }
    if (-not $p.HasExited) { & taskkill.exe /PID $p.Id /T /F 2>&1 | Out-Null }
    $null = $p.WaitForExit(10000)
    $State.Probe = $null
  }

  # Once the old version is stopped or moved, any failure puts it back
  function Restore-Previous {
    $restored = $false
    if (Test-Path -LiteralPath $OldDir) {
      Stop-Plenum
      Remove-Folder $AppDir
      Retry { Move-Item -LiteralPath $OldDir -Destination $AppDir }
      $restored = $true
    }
    if ($Running -and (Get-OurTask)) {
      Start-ScheduledTask -TaskName $TaskName
      if (Wait-ForServer $AppDir @{} $null) {
        Say 'Das Update ist fehlgeschlagen, die bisherige Version l&auml;uft wieder.' 'The update failed, the previous version is running again.'
        return
      }
    }
    if ($restored) {
      Say 'Das Update ist fehlgeschlagen, die bisherige Version ist wieder installiert.' 'The update failed, the previous version is installed again.'
    }
  }

  # ---------- Checks ----------

  if (-not [Environment]::Is64BitOperatingSystem) { Fail 'Plenum gibt es nur f&uuml;r 64-Bit-Windows.' 'Plenum needs 64-bit Windows.' }
  if ($env:PLENUM_HOME) { $Root = [IO.Path]::GetFullPath($env:PLENUM_HOME) } else { $Root = Join-Path $env:LOCALAPPDATA 'Programs\plenum' }
  $Root = $Root.TrimEnd('\')
  $BinDir = Join-Path $Root 'bin'
  $AppDir = Join-Path $Root 'app'
  $OldDir = Join-Path $Root 'app.old'
  $Stage = Join-Path $Root '.new'
  $MarkFile = Join-Path $Root '.plenum-headless'
  $LockFile = Join-Path $Root '.install.lock'
  $Command = Join-Path $BinDir 'plenum.cmd'
  # Nested functions see the variables of this one but cannot set them, so they change this table
  $State = @{ Probe = $null; ProbeDir = $null }

  # Uninstall deletes the folder, so it has to be one of its own
  if (Test-Path -LiteralPath $Root) {
    $ours = (Test-Path -LiteralPath $MarkFile) -and (@(Get-Content -LiteralPath $MarkFile -TotalCount 1)[0] -eq $MarkHome)
    $others = @(Get-ChildItem -LiteralPath $Root -Force | Where-Object { $_.Name -ne '.install.lock' })
    if (-not $ours -and $others.Count -gt 0) {
      Fail "$Root gibt es schon, und es geh&ouml;rt nicht zu Plenum. W&auml;hle mit PLENUM_HOME einen eigenen Ordner." `
        "$Root already exists and does not belong to Plenum. Choose a folder of its own with PLENUM_HOME."
    }
  }
  if ((Test-Path -LiteralPath $Command) -and -not (Test-OurCommand)) {
    Fail "$Command gibt es schon und stammt nicht von diesem Skript." "$Command already exists and was not written by this script."
  }
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -eq '\' }
  if ($existing -and $existing.Description -ne $MarkTask) {
    Fail "Es gibt schon eine andere geplante Aufgabe &bdquo;$TaskName&ldquo;." "There is already another scheduled task `"$TaskName`"."
  }

  New-Item -ItemType Directory -Force -Path $Root | Out-Null
  # Only one install, update or uninstall at a time. Windows lets go of the file when the process ends.
  try {
    $lock = [IO.File]::Open($LockFile, 'OpenOrCreate', 'ReadWrite', 'None')
  } catch {
    Fail 'Plenum wird gerade schon installiert, aktualisiert oder entfernt.' 'Plenum is already being installed, updated or removed.'
  }
  $Swapped = $false
  $Running = $false
  try {
    [IO.File]::WriteAllText($MarkFile, "$MarkHome`n", [Text.Encoding]::ASCII)
    # A run that failed between the two moves left only app.old
    if (-not (Test-Path -LiteralPath $AppDir) -and (Test-Path -LiteralPath $OldDir)) { Retry { Move-Item -LiteralPath $OldDir -Destination $AppDir } }
    Remove-Folder $Stage
    New-Item -ItemType Directory -Path $Stage | Out-Null
    $zip = Join-Path $Stage 'Plenum.zip'
    Get-Package $zip

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $new = Join-Path $Stage 'app'
    try { [IO.Compression.ZipFile]::ExtractToDirectory($zip, $new) } catch { Fail 'Entpacken fehlgeschlagen.' 'Could not unpack the ZIP.' }
    Remove-Item -LiteralPath $zip
    # The ZIP may hold the app in a folder of its own
    if (-not (Test-Path -LiteralPath (Join-Path $new 'Plenum.exe'))) {
      $inner = @(Get-ChildItem -LiteralPath $new -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'Plenum.exe') })
      if ($inner.Count -ne 1) { Fail 'Im ZIP fehlt Plenum.exe.' 'The ZIP does not contain Plenum.exe.' }
      $new = $inner[0].FullName
    }

    # The new version has to run before it replaces the old one
    if ((Invoke-AppCli $new @('help') 30000 @{}) -ne 0) {
      Fail 'Die neue Version startet nicht, die bisherige bleibt.' 'The new version does not start, the previous one stays.'
    }
    Say 'Probestart der neuen Version &hellip;' 'Test start of the new version...'
    if (-not (Test-NewVersion $new)) {
      Fail 'Die neue Version startet nicht ohne Fenster, die bisherige bleibt.' 'The new version does not start without a window, the previous one stays.'
    }

    # ---------- Swap ----------
    $service = -not $env:PLENUM_NO_SERVICE
    $Running = @(Get-OurProcesses).Count -gt 0
    $Swapped = $true
    Stop-Plenum
    Remove-Folder $OldDir
    if (Test-Path -LiteralPath $AppDir) { Retry { Move-Item -LiteralPath $AppDir -Destination $OldDir } }
    Retry { Move-Item -LiteralPath $new -Destination $AppDir }
    Copy-Uninstaller
    Write-Command
    Add-ToPath

    Write-Host ''
    if (-not $service) {
      if (Get-OurTask) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
      $Swapped = $false
      Remove-Folder $OldDir
      Say 'Plenum ist installiert. Ohne geplante Aufgabe startest du es selbst: plenum serve' 'Plenum is installed. Without a scheduled task, start it yourself: plenum serve'
    } else {
      try {
        Register-PlenumTask
      } catch {
        Fail "Die geplante Aufgabe l&auml;sst sich nicht anlegen: $($_.Exception.Message) Mit PLENUM_NO_SERVICE=1 geht es ohne." `
          "Could not create the scheduled task: $($_.Exception.Message) PLENUM_NO_SERVICE=1 installs without it."
      }
      Start-ScheduledTask -TaskName $TaskName
      Say 'Plenum startet &hellip;' 'Starting Plenum...'
      if (-not (Wait-ForServer $AppDir @{} $null)) {
        Fail 'Plenum ist nicht gestartet. Das Protokoll liegt in %APPDATA%\Plenum\logs\main.log.' 'Plenum did not start. The log is in %APPDATA%\Plenum\logs\main.log.'
      }
      $Swapped = $false
      Remove-Folder $OldDir
      Say 'Plenum l&auml;uft ohne Fenster und startet mit deiner Anmeldung bei Windows.' 'Plenum is running without a window and starts when you log in to Windows.'
    }
    Say 'Weiter mit: plenum login (Microsoft) oder plenum sync login (Konten deiner anderen Ger&auml;te)' `
      'Next: plenum login (Microsoft) or plenum sync login (accounts of your other devices)'
  } catch {
    $failure = $_
    Stop-Probe
    if ($Swapped) { try { Restore-Previous } catch { Write-Host $_.Exception.Message } }
    throw $failure
  } finally {
    Stop-Probe
    if ($State.ProbeDir) { try { Remove-Folder $State.ProbeDir } catch { } }
    try { Remove-Folder $Stage } catch { }
    $lock.Close()
  }
}

try {
  Install-PlenumHeadless
  if ($PSCommandPath) { exit 0 }
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  # Run as a file: exit code 1. Through "irm | iex" exit would close the window of the user.
  if ($PSCommandPath) { exit 1 }
}
