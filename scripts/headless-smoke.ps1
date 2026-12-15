# For CI only: installs the headless client from a ZIP with scripts/install-headless.ps1 in Windows PowerShell 5.1,
# checks "plenum status" and the Microsoft sign-in as text, then removes everything with "plenum uninstall", the
# data folder of Plenum included. Runs in .github/workflows/headless.yml and after the Windows build:
#
#   scripts/headless-smoke.ps1 release/Plenum-0.1.0-win-x64.zip
param([Parameter(Mandatory = $true)] [string]$Package)

Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'Only for CI: this deletes the data folder of Plenum.' }

$env:PLENUM_PACKAGE = (Resolve-Path -LiteralPath $Package).Path
$root = Join-Path $env:LOCALAPPDATA 'Programs\plenum'
$plenum = Join-Path $root 'bin\plenum.cmd'
$data = Join-Path $env:APPDATA 'Plenum'
$temp = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
# Empty input as a file: with NUL, plenum would read from the console (CONIN$), as in a console without input
$empty = Join-Path $temp 'plenum-empty-input.txt'
[IO.File]::WriteAllText($empty, '')

function Fail([string]$message) {
  Write-Host "::error::$message"
  exit 1
}

# Runs plenum.cmd through cmd like a user would, with empty input and a time limit
function Invoke-Plenum([string]$arguments, [int]$seconds = 30) {
  $out = Join-Path $temp ('plenum-' + [guid]::NewGuid().ToString('N') + '.txt')
  $p = Start-Process -FilePath cmd.exe -ArgumentList "/d /c `"`"$plenum`" $arguments < `"$empty`" > `"$out`" 2>&1`"" -NoNewWindow -PassThru
  $null = $p.Handle
  if (-not $p.WaitForExit($seconds * 1000)) {
    & taskkill.exe /PID $p.Id /T /F | Out-Null
    Fail "plenum $arguments did not end within $seconds seconds"
  }
  $text = ''
  if (Test-Path -LiteralPath $out) { $text = [IO.File]::ReadAllText($out, [Text.Encoding]::UTF8) }
  Write-Host $text
  return @{ Code = $p.ExitCode; Text = $text }
}

# No usage data from CI, release builds carry the key
New-Item -ItemType Directory -Force -Path $data | Out-Null
[IO.File]::WriteAllText((Join-Path $data 'settings.json'), "{`"usageData`": false}`n", (New-Object Text.UTF8Encoding $false))

Write-Host '== Install (Windows PowerShell 5.1)'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-headless.ps1
if ($LASTEXITCODE -ne 0) {
  Get-ScheduledTask -TaskName Plenum -ErrorAction SilentlyContinue | Get-ScheduledTaskInfo | Format-List | Out-String | Write-Host
  $log = Join-Path $data 'logs\main.log'
  if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 40 | Write-Host }
  Fail "install-headless.ps1 failed with $LASTEXITCODE"
}
$task = Get-ScheduledTask -TaskName Plenum
Write-Host "Task: $($task.State), $($task.Actions[0].Execute) $($task.Actions[0].Arguments)"
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not ($userPath.Split(';') -contains (Join-Path $root 'bin'))) { Fail 'bin folder missing in the PATH of the user' }

Write-Host '== plenum status'
$status = Invoke-Plenum 'status'
if ($status.Code -ne 0) { Fail "plenum status failed with $($status.Code)" }
if ($status.Text -notmatch 'Plenum is running without a window\.') { Fail 'unexpected status' }
if ($status.Text -notmatch 'No account yet') { Fail 'the data folder was not empty' }
# Only the name: the second line is the proof the command checks
$pipe = @(Get-Content -LiteralPath (Join-Path $data 'plenum.pipe'))[0]
Write-Host "CLI pipe: $pipe"

Write-Host '== plenum login nobody@example.com'
# Microsoft's sign-in page as text. Without input the command gives up, and the new account goes again.
$login = Invoke-Plenum 'login nobody@example.com' 120
if ($login.Text -notmatch 'New account nobody@example\.com') { Fail 'login did not start' }
if ($login.Text -notmatch 'login\.(microsoftonline\.com|live\.com)') { Fail 'no Microsoft sign-in page' }
if ((Invoke-Plenum 'status').Text -notmatch 'No account yet') { Fail 'the abandoned account stayed' }

Write-Host '== plenum icloud in a console: hidden password prompt'
# A real console through ConPTY: plenum.cmd starts Plenum.exe without input of its own, and the command has to read
# the console. The made-up password must not show, and iCloud then refuses it.
& python -m pip install --quiet --disable-pip-version-check pywinpty
if ($LASTEXITCODE -ne 0) { Fail 'pip install pywinpty failed' }
$console = Join-Path $temp 'plenum-console.py'
[IO.File]::WriteAllText($console, @'
import re, sys, threading, time
from winpty import PtyProcess

p = PtyProcess.spawn(['cmd.exe', '/d', '/c', sys.argv[1], 'icloud', 'nobody@example.com'], dimensions=(40, 250))
chunks = []

def read():
    while True:
        try:
            chunks.append(p.read(4096))
        except EOFError:
            return

threading.Thread(target=read, daemon=True).start()

def text():
    return re.sub(r'\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)', '', ''.join(chunks))

def until(s, seconds):
    end = time.time() + seconds
    while time.time() < end:
        if s in text():
            return True
        time.sleep(0.2)
    return False

ok = until('App-specific password (hidden):', 90)
if ok:
    p.write('abcd-efgh-ijkl-mnop\r')
    ok = until('Checking the iCloud sign-in', 30)
    end = time.time() + 60
    while p.isalive() and time.time() < end:
        time.sleep(0.5)
out = text()
print(out)
if p.isalive():
    p.terminate(force=True)
if not ok:
    sys.exit('plenum did not ask for the password or did not read the answer from the console')
if 'abcd-efgh' in out:
    sys.exit('the password showed in the console')
'@)
& python $console $plenum
if ($LASTEXITCODE -ne 0) { Fail 'hidden password prompt in a console failed' }

Write-Host '== Uninstall'
$env:PLENUM_PURGE = '1'
$uninstall = Invoke-Plenum 'uninstall' 60
if ($uninstall.Code -ne 0) { Fail "plenum uninstall failed with $($uninstall.Code)" }
if (Test-Path -LiteralPath $root) { Fail "$root is still there" }
if (Test-Path -LiteralPath $data) { Fail "$data is still there" }
if (Get-ScheduledTask -TaskName Plenum -ErrorAction SilentlyContinue) { Fail 'the scheduled task is still there' }
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($userPath -and ($userPath.Split(';') -contains (Join-Path $root 'bin'))) { Fail 'bin folder still in the PATH' }
$left = @(Get-Process -Name Plenum -ErrorAction SilentlyContinue)
if ($left.Count -gt 0) { Fail 'Plenum still runs' }
Write-Host 'Headless client on Windows: install, status, sign-in page and uninstall work.'
