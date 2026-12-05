@echo off
setlocal DisableDelayedExpansion

cd /d "%~dp0"

rem Preserve the normal user temp roots for PHOENIX itself. A relaunched Host may
rem inherit the updater's intentionally short TEMP/TMP values, so restore the
rem original runtime values before starting normal application processes.
if defined PHOENIX_RUNTIME_TEMP set "TEMP=%PHOENIX_RUNTIME_TEMP%"
if defined PHOENIX_RUNTIME_TMP set "TMP=%PHOENIX_RUNTIME_TMP%"
if not defined PHOENIX_RUNTIME_TEMP set "PHOENIX_RUNTIME_TEMP=%TEMP%"
if not defined PHOENIX_RUNTIME_TMP set "PHOENIX_RUNTIME_TMP=%TMP%"

rem Recover from a stale terminal PATH before asking to install anything.
call :ensure_node
if errorlevel 1 exit /b 1

where corepack >nul 2>nul
if errorlevel 1 (
  echo Corepack is not bundled with this Node.js release; using pinned Corepack 0.34.6.
  set "PHOENIX_PNPM=npm.cmd exec --yes corepack@0.34.6 pnpm --"
) else (
  set "PHOENIX_PNPM=corepack pnpm"
)

rem Normal stable updates are owned by the detached watcher started by the
rem Windows supervisor below. The managed updater remains an opt-in recovery
rem path for a legacy checkout that must be realigned to promoted stable.
if exist ".phoenix-managed-install" if "%PHOENIX_STABLE_REPAIR%"=="1" (
  if not "%PHOENIX_AUTO_UPDATE%"=="0" if exist "scripts\phoenix-managed-update.mjs" (
    if exist "scripts\phoenix-windows-command-shim.mjs" (
      node scripts\phoenix-windows-command-shim.mjs scripts\phoenix-managed-update.mjs --startup
    ) else (
      node scripts\phoenix-managed-update.mjs --startup
    )
    if errorlevel 12 (
      echo PHOENIX stable recovery failed. Review .git\phoenix-update-state.json before continuing.
      exit /b 12
    )
  )
)

if not exist "node_modules\.pnpm" (
  echo Preparing PHOENIX dependencies...
  call %PHOENIX_PNPM% install --frozen-lockfile || exit /b 1
)

if not exist "apps\cli\lib\bin.js" (
  echo Building PHOENIX for the first run...
  call %PHOENIX_PNPM% run build || exit /b 1
)

rem HARDNESS self-protection is a launcher fact, not a model instruction. The
rem live checkout and PHOENIX data home become non-writable to model-controlled
rem file/shell capabilities. A detached sibling worktree is the writable place
rem for self-evolution. Failure to create it leaves self-modification read-only.
if not "%PHOENIX_HARDNESS_SELF_PROTECT%"=="0" (
  set "PHOENIX_RUNTIME_ROOT=%CD%"
  if exist "scripts\phoenix-evolution-worktree.mjs" (
    for /f "usebackq delims=" %%P in (`node scripts\phoenix-evolution-worktree.mjs`) do set "PHOENIX_EVOLUTION_ROOT=%%P"
  )
)

rem Keep updater staging paths deliberately short on Windows. Only the updater
rem watcher receives these roots; PHOENIX itself retains the user's normal TEMP.
set "PHOENIX_UPDATE_TEMP=%USERPROFILE%\p"
if not exist "%PHOENIX_UPDATE_TEMP%" mkdir "%PHOENIX_UPDATE_TEMP%" >nul 2>nul

rem The supervisor owns the exact Host PID and binds the updater watcher to that
rem process. This avoids PowerShell/cmd.exe PID ambiguity during Restart.
if exist "scripts\phoenix-windows-supervisor.mjs" (
  node scripts\phoenix-windows-supervisor.mjs %*
  exit /b %errorlevel%
)

rem Legacy fallback for checkouts that do not yet contain the supervisor.
call %PHOENIX_PNPM% run phoenix -- %*
exit /b %errorlevel%

:ensure_node
call :check_node
if not errorlevel 1 exit /b 0
call :refresh_path
call :check_node
if not errorlevel 1 exit /b 0
echo PHOENIX requires Node.js 22.19+ within 22.x, or 24+.
echo Install a compatible Node.js LTS from https://nodejs.org/en/download/
where winget.exe >nul 2>nul
if errorlevel 1 exit /b 1
if "%PHOENIX_INSTALL_PREREQUISITES%"=="0" exit /b 1
if "%PHOENIX_INSTALL_PREREQUISITES%"=="1" goto install_node
if defined CI exit /b 1
choice /C YN /N /T 30 /D N /M "Install Node.js LTS with Windows Package Manager now? [Y/N]"
if not "%errorlevel%"=="1" exit /b 1

:install_node
winget.exe install --id OpenJS.NodeJS.LTS --exact --source winget --accept-package-agreements --accept-source-agreements
if errorlevel 1 (
  echo Node.js installation failed. Review the winget output above.
  exit /b 1
)
call :refresh_path
call :check_node
if not errorlevel 1 exit /b 0
echo Node.js or npm is still missing or incompatible. Open a new terminal and retry.
exit /b 1

:check_node
where node.exe >nul 2>nul
if errorlevel 1 exit /b 1
where npm.cmd >nul 2>nul
if errorlevel 1 exit /b 1
node -e "const v=process.versions.node.split('.').map(Number);process.exit((v[0]===22 && v[1]>=19)||v[0]>=24?0:1)"
exit /b %errorlevel%

:refresh_path
rem Refresh this process only; never change the user's permanent environment.
for /f "usebackq delims=" %%P in (`powershell.exe -NoProfile -NonInteractive -Command "$paths = @([Environment]::GetEnvironmentVariable('Path','Machine'),[Environment]::GetEnvironmentVariable('Path','User'),$env:Path); (($paths -join ';') -split ';' | Where-Object { $_ } | Select-Object -Unique) -join ';'"`) do set "PATH=%%P"
call :check_node
if not errorlevel 1 exit /b 0
rem The MSI default directory also works when the registry PATH is incomplete.
if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
exit /b 0
