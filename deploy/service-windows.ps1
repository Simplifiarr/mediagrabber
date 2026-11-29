# MediaGrabber - run as a Windows service
#
# Installs MediaGrabber as a background service: it starts when Windows starts (before
# anyone signs in), runs with no window, and comes straight back up after an update from
# the app, a crash, or a reboot. It runs as your Windows account, so it sees the same
# tools (yt-dlp, spotdl), settings and library folders as when you start it by hand.
#
# It is registered as a Windows scheduled task named "MediaGrabber" (Task Scheduler >
# Task Scheduler Library), which needs no extra software and stores no password.
# deploy\supervisor.cjs inside it keeps the server running.
#
# Examples (it asks for admin rights when it needs them):
#   .\deploy\service-windows.ps1 -Install
#   .\deploy\service-windows.ps1 -Status
#   .\deploy\service-windows.ps1 -Restart
#   .\deploy\service-windows.ps1 -Stop          # stops it until the next -Start or reboot
#   .\deploy\service-windows.ps1 -Uninstall
#   .\deploy\service-windows.ps1 -Install -Port 3001 -ServerArgs '--port 3001 --data-dir "D:\MediaGrabber-test"'
#
# Limits: it can't reach mapped network drives or other PCs' shares (Windows gives a
# service with no stored password no network sign-in). Local and USB drives work.

param(
    [switch]$Install,
    [switch]$Uninstall,
    [switch]$Start,
    [switch]$Stop,
    [switch]$Restart,
    [switch]$Status,
    [int]$Port = 3000,
    # Arguments for the server. Default: --port <Port>; the data folder comes from .env.
    [string]$ServerArgs = "",
    # Print machine-readable status (used by the app).
    [switch]$Json
)

$ErrorActionPreference = "Stop"
$AppDir = Split-Path -Parent $PSScriptRoot
$TaskName = if ($Port -eq 3000) { "MediaGrabber" } else { "MediaGrabber-$Port" }
$PidFile = Join-Path $AppDir "logs\supervisor-$Port.json"
$LogFile = Join-Path $AppDir "logs\server-$Port.log"
if (-not $ServerArgs) { $ServerArgs = "--port $Port" }

function Write-Step($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg)   { Write-Host "    $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "    $msg" -ForegroundColor Yellow }

function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-Task { Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }

function Get-Listener {
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $conn) { return $null }
    return Get-CimInstance Win32_Process -Filter "ProcessId=$($conn.OwningProcess)"
}

function Wait-Healthy([int]$Seconds = 90) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        try {
            if ((Invoke-WebRequest "http://127.0.0.1:$Port/" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200) { return $true }
        } catch {}
        Start-Sleep -Seconds 2
    }
    return $false
}

function Stop-Supervised {
    # Task Scheduler only ends the supervisor, so stop the server it started as well.
    $task = Get-Task
    if ($task -and $task.State -eq 'Running') { Stop-ScheduledTask -TaskName $TaskName }
    if (Test-Path $PidFile) {
        try {
            $info = Get-Content $PidFile -Raw | ConvertFrom-Json
            foreach ($p in @($info.supervisor, $info.child)) {
                if ($p) { & taskkill.exe /T /F /PID $p 2>$null | Out-Null }
            }
        } catch {}
        Remove-Item -Force $PidFile -ErrorAction SilentlyContinue
    }
    $until = (Get-Date).AddSeconds(15)
    while ((Get-Listener) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 500 }
}

function Show-Status {
    $task = Get-Task
    $listener = Get-Listener
    $running = [bool]($listener)
    if ($Json) {
        [pscustomobject]@{
            installed = [bool]$task
            task_name = $TaskName
            task_state = if ($task) { "$($task.State)" } else { "" }
            listening = $running
        } | ConvertTo-Json -Compress
        return
    }
    if ($task) {
        Write-Ok "Service '$TaskName' is installed (task state: $($task.State))."
    } else {
        Write-Warn "Service '$TaskName' is not installed."
    }
    if ($running) { Write-Ok "MediaGrabber is answering on port $Port (PID $($listener.ProcessId))." }
    else { Write-Warn "Nothing is listening on port $Port." }
    Write-Host "    Log: $LogFile"
}

if ($Status -or -not ($Install -or $Uninstall -or $Start -or $Stop -or $Restart)) {
    Show-Status
    exit 0
}

# Every other action changes a service, which needs admin rights. Ask once, then rerun.
if (-not (Test-Admin)) {
    Write-Step "Asking Windows for admin rights..."
    $shell = (Get-Process -Id $PID).Path
    $argList = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$PSCommandPath`"")
    foreach ($name in @("Install", "Uninstall", "Start", "Stop", "Restart")) {
        if ((Get-Variable $name).Value) { $argList += "-$name" }
    }
    $argList += @("-Port", "$Port", "-ServerArgs", "`"$($ServerArgs -replace '"', '\"')`"")
    $p = Start-Process -FilePath $shell -ArgumentList $argList -Verb RunAs -Wait -PassThru
    exit $p.ExitCode
}

if ($Uninstall) {
    Write-Step "Removing the MediaGrabber service..."
    Stop-Supervised
    if (Get-Task) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
    Write-Ok "Removed. Start MediaGrabber by hand with deploy\start-windows.bat from now on."
    exit 0
}

if ($Stop) {
    Write-Step "Stopping MediaGrabber..."
    Stop-Supervised
    Write-Ok "Stopped. It starts again on the next reboot, or run -Start."
    exit 0
}

if ($Install) {
    $node = (Get-Command node -ErrorAction SilentlyContinue).Source
    if (-not $node) { throw "Node.js isn't on PATH. Run deploy\install-windows.ps1 first." }
    if (-not (Test-Path (Join-Path $AppDir "dist-server\server.cjs"))) {
        throw "No build found in $AppDir. Run the updater or deploy\install-windows.ps1 first."
    }

    # A server started by hand would hold the port; the service replaces it.
    $listener = Get-Listener
    if ($listener -and $listener.CommandLine -and $listener.CommandLine -notmatch 'server\.cjs') {
        throw "Port $Port is used by $($listener.Name) (PID $($listener.ProcessId)), not MediaGrabber."
    }
    Stop-Supervised
    $listener = Get-Listener
    if ($listener) {
        Write-Step "Stopping the MediaGrabber you started by hand (PID $($listener.ProcessId))..."
        & taskkill.exe /T /F /PID $listener.ProcessId 2>$null | Out-Null
        $until = (Get-Date).AddSeconds(15)
        while ((Get-Listener) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 500 }
    }

    Write-Step "Installing the '$TaskName' service..."
    $supervisor = Join-Path $AppDir "deploy\supervisor.cjs"
    $action = New-ScheduledTaskAction -Execute $node -Argument "`"$supervisor`" $ServerArgs" -WorkingDirectory $AppDir
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    # S4U: runs as you whether or not you're signed in, without storing your password.
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
        -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal `
        -Settings $settings -Description "MediaGrabber on port $Port ($AppDir). Managed by deploy\service-windows.ps1." -Force | Out-Null
    Write-Ok "Installed. It starts with Windows and restarts itself after updates and crashes."
    $Start = $true
}

if ($Restart) {
    Write-Step "Restarting MediaGrabber..."
    Stop-Supervised
    $Start = $true
}

if ($Start) {
    if (-not (Get-Task)) { throw "The service isn't installed. Run with -Install first." }
    if ((Get-Task).State -ne 'Running') { Start-ScheduledTask -TaskName $TaskName }
    Write-Step "Waiting for MediaGrabber on port $Port..."
    if (Wait-Healthy) {
        Write-Host "==> MediaGrabber is running as a service at http://127.0.0.1:$Port" -ForegroundColor Green
    } else {
        Write-Host "==> MediaGrabber didn't answer within 90s. Last lines of $($LogFile):" -ForegroundColor Red
        if (Test-Path $LogFile) { Get-Content $LogFile -Tail 20 | ForEach-Object { Write-Host "    $_" } }
        exit 1
    }
}
