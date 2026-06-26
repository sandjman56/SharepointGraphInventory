@echo off
setlocal EnableDelayedExpansion

set "SCRIPT_DIR=%~dp0"
set "VENV_DIR=%SCRIPT_DIR%.venv"
set "VENV_PY=%VENV_DIR%\Scripts\python.exe"
set "VENV_PYW=%VENV_DIR%\Scripts\pythonw.exe"

REM ── First-run setup ───────────────────────────────────────────────────
if not exist "%VENV_PY%" (
    echo Folder Inventory - First Run Setup
    echo =====================================
    echo.

    REM Find Python (py launcher preferred, then python on PATH)
    set "SYS_PY="
    where py     >nul 2>&1 && set "SYS_PY=py"
    if "!SYS_PY!"=="" (
        where python >nul 2>&1 && set "SYS_PY=python"
    )

    if "!SYS_PY!"=="" (
        echo ERROR: Python 3.10 or later is required but was not found.
        echo.
        echo  1. Go to https://python.org/downloads
        echo  2. Download Python 3.10 or later
        echo  3. During installation, check "Add Python to PATH"
        echo  4. Re-run this file
        echo.
        pause
        exit /b 1
    )

    echo Creating Python environment...
    !SYS_PY! -m venv "%VENV_DIR%"
    if errorlevel 1 (
        echo.
        echo ERROR: Failed to create the Python environment.
        echo Please ensure Python 3.10+ is installed correctly.
        pause
        exit /b 1
    )

    echo Installing packages ^(this may take a minute^)...
    "%VENV_DIR%\Scripts\pip.exe" install -r "%SCRIPT_DIR%requirements.txt" --quiet --disable-pip-version-check
    if errorlevel 1 (
        echo.
        echo ERROR: Failed to install required packages.
        echo Check your internet connection and try again.
        pause
        exit /b 1
    )

    echo.
    echo Setup complete. Launching Folder Inventory...
    echo.
    timeout /t 1 /nobreak >nul
)

REM ── Launch app with no console window ────────────────────────────────
start "" "%VENV_PYW%" "%SCRIPT_DIR%launch.py"
