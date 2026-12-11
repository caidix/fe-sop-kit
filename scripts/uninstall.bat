@echo off
REM fe-sop-kit Windows launcher — runs uninstall.sh with Git Bash.
REM Usage:  scripts\uninstall.bat  [args]
REM   args are forwarded to uninstall.sh, e.g.  uninstall.bat --dry-run
REM   Windows 没有交互确认时请加 --yes；建议先跑 --dry-run 看要删什么。
setlocal enabledelayedexpansion

set "SCRIPT_DIR=%~dp0"
set "BASH_EXE="

if exist "%ProgramFiles%\Git\bin\bash.exe" (
  set "BASH_EXE=%ProgramFiles%\Git\bin\bash.exe"
) else if exist "%ProgramFiles(x86)%\Git\bin\bash.exe" (
  set "BASH_EXE=%ProgramFiles(x86)%\Git\bin\bash.exe"
) else if exist "%LOCALAPPDATA%\Programs\Git\bin\bash.exe" (
  set "BASH_EXE=%LOCALAPPDATA%\Programs\Git\bin\bash.exe"
)

if not defined BASH_EXE (
  echo [ERROR] Git Bash not found. Please install Git for Windows:
  echo   https://git-scm.com/download/win
  echo Or open Git Bash and run:  bash scripts/uninstall.sh
  exit /b 1
)

"%BASH_EXE%" "%SCRIPT_DIR%uninstall.sh" %*
exit /b %ERRORLEVEL%
