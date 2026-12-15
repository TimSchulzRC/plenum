# Removes the Plenum headless client that install-headless.ps1 set up on Windows (docs/headless.md):
#
#   plenum uninstall
#   irm https://raw.githubusercontent.com/TimSchulzRC/plenum/main/scripts/uninstall-headless.ps1 | iex
#
# Stops and removes the scheduled task, the app, the command and its PATH entry, but only what
# install-headless.ps1 wrote: the files and the task carry its mark. Asks before it deletes accounts and sign-ins
# (%APPDATA%\Plenum). PLENUM_PURGE=1 deletes them without asking, PLENUM_PURGE=0 keeps them. PLENUM_HOME as for
# install-headless.ps1.
#
# The file stays ASCII like install-headless.ps1, German messages write umlauts as HTML entities.

function Uninstall-PlenumHeadless {
  Set-StrictMode -Version 3
  $ErrorActionPreference = 'Stop'

  $TaskName = 'Plenum'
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
  function Remove-Folder([string]$path) {
    if (-not (Test-Path -LiteralPath $path)) { return }
    for ($i = 1; ; $i++) {
      try { Remove-Item -LiteralPath $path -Recurse -Force; return } catch { if ($i -ge 20) { throw } ; Start-Sleep -Milliseconds 500 }
    }
  }

  # Question in the console. Without one (input redirected): no.
  function Confirm-Purge([string]$german, [string]$english) {
    if ([Console]::IsInputRedirected) { Write-Host ''; return $false }
    if ($De) { $answer = Read-Host ([Net.WebUtility]::HtmlDecode($german) + ' [j/N]') } else { $answer = Read-Host ($english + ' [y/N]') }
    return $answer -match '^(j|ja|y|yes)$'
  }

  # "plenum uninstall" starts the copy in the folder of the installation
  if ($env:PLENUM_HOME) {
    $Root = [IO.Path]::GetFullPath($env:PLENUM_HOME)
  } elseif ($PSScriptRoot -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.plenum-headless'))) {
    $Root = $PSScriptRoot
  } else {
    $Root = Join-Path $env:LOCALAPPDATA 'Programs\plenum'
  }
  $Root = $Root.TrimEnd('\')
  $BinDir = Join-Path $Root 'bin'
  $AppDir = Join-Path $Root 'app'
  $OldDir = Join-Path $Root 'app.old'
  $MarkFile = Join-Path $Root '.plenum-headless'
  $LockFile = Join-Path $Root '.install.lock'
  $Command = Join-Path $BinDir 'plenum.cmd'
  # The installed version knows its data folder: builds from pull requests use "Plenum (dev)"
  $DataDir = $null
  $exe = Join-Path $AppDir 'Plenum.exe'
  if (Test-Path -LiteralPath $exe) {
    # The command writes UTF-8, PowerShell reads in the code page of the console
    $encoding = [Console]::OutputEncoding
    $env:ELECTRON_RUN_AS_NODE = '1'
    try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }
    try {
      $DataDir = & $exe (Join-Path $AppDir 'resources\app.asar\out\cli\cli.js') data-dir | Select-Object -First 1
    } catch {
      $DataDir = $null
    } finally {
      Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
      try { [Console]::OutputEncoding = $encoding } catch { }
    }
  }
  if (-not $DataDir) {
    if ($env:PLENUM_USER_DATA_DIR) { $DataDir = $env:PLENUM_USER_DATA_DIR } else { $DataDir = Join-Path $env:APPDATA 'Plenum' }
  }

  # Not while install-headless.ps1 installs or updates, or another uninstall runs. The marker and the lock file
  # go last, after the question about the data: until then, a new install or uninstall stops, and after Ctrl+C
  # the folder still counts as Plenum's.
  $ours = (Test-Path -LiteralPath $MarkFile) -and (@(Get-Content -LiteralPath $MarkFile -TotalCount 1)[0] -eq $MarkHome)
  $lock = $null
  if ($ours) {
    try {
      $lock = [IO.File]::Open($LockFile, 'OpenOrCreate', 'ReadWrite', 'None')
    } catch {
      Fail 'Plenum wird gerade installiert, aktualisiert oder entfernt. Bitte danach noch einmal.' 'Plenum is being installed, updated or removed. Please try again afterwards.'
    }
  }
  try {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -eq '\' }
    if ($task -and $task.Description -eq $MarkTask) {
      Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
      Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
      Say "Geplante Aufgabe &bdquo;$TaskName&ldquo; entfernt." "Removed the scheduled task `"$TaskName`"."
    }

    if ($ours) {
      # Also a "plenum serve" in a console: Windows does not delete files of a running program
      $running = @(Get-Process -Name Plenum -ErrorAction SilentlyContinue | Where-Object {
          $path = $null
          try { $path = $_.Path } catch { }
          $path -and ($path.StartsWith($AppDir + '\', 'OrdinalIgnoreCase') -or $path.StartsWith($OldDir + '\', 'OrdinalIgnoreCase'))
        })
      foreach ($p in $running) { & taskkill.exe /PID $p.Id /T /F 2>&1 | Out-Null }
      foreach ($p in $running) { $null = $p.WaitForExit(15000) }
    }

    # Only the command install-headless.ps1 wrote
    if (Test-Path -LiteralPath $Command) {
      $lines = @(Get-Content -LiteralPath $Command -TotalCount 2)
      if ($lines.Count -ge 2 -and $lines[1] -eq $MarkCommand) { Remove-Item -LiteralPath $Command -Force }
    }
    $path = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($ours -and $path) {
      $parts = @($path.Split(';') | Where-Object { $_ -ne '' })
      $kept = @($parts | Where-Object { $_.TrimEnd('\') -ine $BinDir })
      if ($kept.Count -ne $parts.Count) { [Environment]::SetEnvironmentVariable('Path', $kept -join ';', 'User') }
    }

    # Only a folder install-headless.ps1 created, and in it only what the script put there
    if (Test-Path -LiteralPath $Root) {
      if ($ours) {
        foreach ($item in @($AppDir, $OldDir, (Join-Path $Root '.new'), (Join-Path $Root 'update.ps1'), (Join-Path $Root 'uninstall.ps1'))) { Remove-Folder $item }
        if ((Test-Path -LiteralPath $BinDir) -and @(Get-ChildItem -LiteralPath $BinDir -Force).Count -eq 0) { Remove-Item -LiteralPath $BinDir }
        Say "App entfernt ($Root)." "Removed the app ($Root)."
      } else {
        Say "$Root bleibt: Der Ordner stammt nicht von install-headless.ps1." "$Root stays: install-headless.ps1 did not create it."
      }
    }

    if (Test-Path -LiteralPath $DataDir) {
      $purge = $env:PLENUM_PURGE
      if (-not $purge) {
        if (Confirm-Purge "Auch Konten, Anmeldungen und den MCP-Schl&uuml;ssel l&ouml;schen ($DataDir)? Plenum mit Fenster auf diesem Rechner nutzt denselben Ordner." `
            "Also delete accounts, sign-ins and the MCP key ($DataDir)? Plenum with a window on this machine uses the same folder.") {
          $purge = '1'
        } else {
          $purge = '0'
        }
      }
      if ($purge -eq '1') {
        Remove-Folder $DataDir
        Say 'Konten und Anmeldungen gel&ouml;scht.' 'Deleted accounts and sign-ins.'
      } else {
        Say "Konten und Anmeldungen bleiben in $DataDir." "Accounts and sign-ins stay in $DataDir."
      }
    }
    # The marker goes last but still under the lock: after Ctrl+C the folder still counts as Plenum's, and an
    # install waiting for the lock finds no half-removed folder that still carries the marker
    if ($ours) { Remove-Item -LiteralPath $MarkFile -Force -ErrorAction SilentlyContinue }
  } finally {
    if ($lock) { $lock.Close() }
  }

  if ($ours) {
    # Windows deletes no open file: the lock file only after closing it
    Remove-Item -LiteralPath $LockFile -Force -ErrorAction SilentlyContinue
    if (@(Get-ChildItem -LiteralPath $Root -Force).Count -eq 0) { Remove-Item -LiteralPath $Root }
  }

  if (Get-Command claude -ErrorAction SilentlyContinue) {
    Say 'Den Eintrag bei Claude Code entfernst du mit: claude mcp remove --scope user plenum' 'To remove the entry from Claude Code: claude mcp remove --scope user plenum'
  }
  Say 'Plenum ist entfernt.' 'Plenum is removed.'
}

try {
  Uninstall-PlenumHeadless
  if ($PSCommandPath) { exit 0 }
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  if ($PSCommandPath) { exit 1 }
}
