@echo off
setlocal
set "KANTKOD_LAUNCHER=%~f0"
set "KANTKOD_LAUNCH_MODE=%~1"
if not "%~1"=="" if /i not "%~1"=="--check" (
    echo Usage: %~nx0 [--check]
    exit /b 2
)
powershell.exe -NoProfile -Command "$source = Get-Content -Raw -Encoding UTF8 -LiteralPath $env:KANTKOD_LAUNCHER; $marker = '# PowerShell entry point'; Invoke-Expression ($source.Substring($source.LastIndexOf($marker)))"
exit /b %errorlevel%

# PowerShell entry point
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $env:KANTKOD_LAUNCHER
$frontend = Join-Path $root 'frontend'
$local = Join-Path $root 'local\windows-check'
$apiAddress = 'http://127.0.0.1:8000'
$webAddress = 'http://127.0.0.1:5173'
$api = $null

try {
    Set-Location -LiteralPath $root
    $runtime = $null
    if (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) {
        $runtime = Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' |
            Sort-Object Version -Descending | Select-Object -First 1
    }
    if ($runtime) {
        $bundle = Join-Path $runtime.InstallLocation 'dependencies'
        $env:Path += ";$bundle\node\bin;$bundle\bin\fallback;$bundle\native\poppler\Library\bin"
    }

    $pythonCandidates = @($env:KANTKOD_PYTHON)
    if (Get-Command py.exe -ErrorAction SilentlyContinue) {
        try {
            $pythonCandidates += (py.exe -3 -c 'import sys; print(sys.executable)' 2>$null)
        } catch {
            # The launcher can be installed without a registered Python.
        }
    }
    $pythonCandidates += Get-Command python.exe -All -ErrorAction SilentlyContinue |
        Where-Object { $_.Source -notlike '*\Microsoft\WindowsApps\python.exe' } |
        Select-Object -ExpandProperty Source
    if ($runtime) { $pythonCandidates += Join-Path $bundle 'python\python.exe' }
    $python = $null
    foreach ($candidate in ($pythonCandidates | Where-Object { $_ } | Select-Object -Unique)) {
        if (!(Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
        $version = & $candidate -c 'import platform,sys; print(platform.python_version()); sys.exit(sys.version_info < (3,10))'
        if ($LASTEXITCODE -eq 0) {
            $python = $candidate
            Write-Host "[OK] Python $version"
            break
        }
    }
    if (!$python) { throw 'Нужен Python 3.10 или новее. Путь можно задать переменной KANTKOD_PYTHON.' }

    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    if (!$node) { throw 'Нужен Node.js 22.12 или новее.' }
    $nodeVersion = [version]((& $node.Source --version).TrimStart('v'))
    if ($nodeVersion -lt [version]'22.12') { throw "Нужен Node.js 22.12 или новее. Найден $nodeVersion." }
    Write-Host "[OK] Node.js $nodeVersion"

    $vite = Join-Path $frontend 'node_modules\vite\bin\vite.js'
    $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    $pnpm = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $vite -PathType Leaf) {
        Write-Host '[OK] Vite уже установлен'
    } elseif ($npm -or $pnpm) {
        Write-Host '[OK] Доступна установка зависимостей фронтенда'
    } else {
        throw 'Для установки фронтенда нужен npm или pnpm.'
    }

    $ocrIssues = @()
    foreach ($tool in 'pdfinfo.exe', 'pdftoppm.exe') {
        if (!(Get-Command $tool -ErrorAction SilentlyContinue)) { $ocrIssues += "$tool отсутствует в PATH" }
    }
    try {
        $language = [Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]::new('ru')
        $engine = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]::TryCreateFromLanguage($language)
        if (!$engine) { $ocrIssues += 'установите русский язык распознавания Windows' }
    } catch {
        $ocrIssues += "Windows OCR недоступен: $($_.Exception.Message)"
    }
    if ($ocrIssues.Count) {
        Write-Warning ("OCR: " + ($ocrIssues -join '; '))
    } else {
        Write-Host '[OK] Poppler и Windows OCR (ru)'
    }

    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 8000, 5173 -ErrorAction SilentlyContinue |
        Select-Object LocalPort, OwningProcess -Unique)
    if ($listeners.Count) {
        foreach ($listener in $listeners) {
            $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)"
            $command = if ($process) { $process.CommandLine } else { '' }
            $parent = if ($process) { Get-CimInstance Win32_Process -Filter "ProcessId = $($process.ParentProcessId)" } else { $null }
            $parentCommand = if ($parent -and $parent.CommandLine) { $parent.CommandLine } else { '' }
            $projectVenv = Join-Path $local 'venv\Scripts\python.exe'
            $isProjectApi = $command -and $command -match '(?i)\buvicorn\s+backend\.main:app\b' -and (
                $command.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
                $parentCommand.IndexOf($projectVenv, [StringComparison]::OrdinalIgnoreCase) -ge 0)
            $isProjectServer = ($listener.LocalPort -eq 8000 -and $isProjectApi) -or
                ($listener.LocalPort -eq 5173 -and $command -and
                    $command.IndexOf((Join-Path $frontend 'node_modules\vite\bin\vite.js'), [StringComparison]::OrdinalIgnoreCase) -ge 0)
            if ($env:KANTKOD_LAUNCH_MODE -eq '--check' -or !$isProjectServer) {
                throw "Порт $($listener.LocalPort) занят (PID $($listener.OwningProcess)). Остановите процесс и повторите запуск."
            }
            Write-Host "[INFO] Останавливаю прежний сервер на порту $($listener.LocalPort) (PID $($listener.OwningProcess))"
            Stop-Process -Id $listener.OwningProcess -Force -ErrorAction Stop
        }
        $deadline = (Get-Date).AddSeconds(10)
        do {
            $remaining = @(Get-NetTCPConnection -State Listen -LocalPort 8000, 5173 -ErrorAction SilentlyContinue)
            if (!$remaining.Count) { break }
            Start-Sleep -Milliseconds 250
        } while ((Get-Date) -lt $deadline)
        if ($remaining.Count) { throw 'Не удалось освободить порты 8000 и 5173.' }
    }
    Write-Host '[OK] Порты 8000 и 5173 свободны'
    if ($env:KANTKOD_LAUNCH_MODE -eq '--check') {
        if ($ocrIssues.Count) { exit 1 }
        exit 0
    }

    New-Item -ItemType Directory -Force -Path $local | Out-Null
    $venv = Join-Path $local 'venv'
    $venvPython = Join-Path $venv 'Scripts\python.exe'
    $venvReady = $false
    if (Test-Path -LiteralPath $venvPython -PathType Leaf) {
        try {
            & $venvPython -c 'import sys; sys.exit(sys.version_info < (3,10))' 2>$null
            $venvReady = $LASTEXITCODE -eq 0
        } catch {
            $venvReady = $false
        }
    }
    if (!$venvReady) {
        if (Test-Path -LiteralPath $venv) {
            $localRoot = (Resolve-Path -LiteralPath $local).ProviderPath
            $venvPath = (Resolve-Path -LiteralPath $venv).ProviderPath
            if ($venvPath -ne (Join-Path $localRoot 'venv') -or
                (Get-Item -LiteralPath $venv).Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Не удалось безопасно заменить окружение Python: $venvPath"
            }
            $backupName = 'venv.backup-' + [guid]::NewGuid().ToString('N')
            Rename-Item -LiteralPath $venvPath -NewName $backupName
            Write-Host "[INFO] Прежнее окружение сохранено в $backupName"
        }
        Write-Host '[INFO] Создаю виртуальное окружение Python'
        & $python -m venv $venv
        if ($LASTEXITCODE -ne 0) { throw 'Не удалось создать виртуальное окружение Python.' }
    }
    Write-Host '[INFO] Проверяю зависимости API'
    & $venvPython -m pip install --quiet --disable-pip-version-check -r (Join-Path $root 'backend\requirements.txt')
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось установить зависимости API.' }

    if (!(Test-Path -LiteralPath $vite -PathType Leaf)) {
        Push-Location -LiteralPath $frontend
        try {
            if ($npm) { & $npm.Source ci } else { & $pnpm.Source install --frozen-lockfile }
            if ($LASTEXITCODE -ne 0) { throw 'Не удалось установить зависимости фронтенда.' }
        } finally {
            Pop-Location
        }
    }

    # Windows closes this non-inheritable handle even if the console is closed abruptly.
    Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class KantkodServerJob
{
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, IntPtr name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int informationClass, ref ExtendedLimits limits, uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    private const uint KillOnJobClose = 0x2000;
    private const int ExtendedLimitInformation = 9;

    public static void BindToLauncher()
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, IntPtr.Zero);
        if (job == IntPtr.Zero)
            throw new Win32Exception(Marshal.GetLastWin32Error());

        var limits = new ExtendedLimits();
        limits.Basic.Flags = KillOnJobClose;
        if (!SetInformationJobObject(job, ExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits)))
            || !AssignProcessToJobObject(job, GetCurrentProcess()))
        {
            int error = Marshal.GetLastWin32Error();
            CloseHandle(job);
            throw new Win32Exception(error);
        }
        // Keep the handle open until Windows exits the launcher.
    }
}
"@
    [KantkodServerJob]::BindToLauncher()

    $env:KANTKOD_LIBRARY = Join-Path $local 'library.json'
    $apiArguments = '-m uvicorn backend.main:app --host 127.0.0.1 --port 8000'
    $envFile = Join-Path $root '.env'
    if (Test-Path -LiteralPath $envFile -PathType Leaf) {
        $apiArguments += ' --env-file "' + $envFile + '"'
    }
    $apiErrors = Join-Path $local 'api.stderr.log'
    $api = Start-Process -FilePath $venvPython -ArgumentList $apiArguments `
        -WorkingDirectory $root -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $local 'api.stdout.log') -RedirectStandardError $apiErrors

    $deadline = (Get-Date).AddSeconds(20)
    while ($true) {
        try {
            $apiSchema = Invoke-RestMethod -Uri "$apiAddress/openapi.json" -TimeoutSec 1
            break
        } catch {
            if ($api.HasExited -or (Get-Date) -ge $deadline) { throw "API не запустился. Журнал: $apiErrors" }
            Start-Sleep -Milliseconds 250
        }
    }

    if (!$apiSchema.paths.'/api/v1/scenarios/catalog'.get) {
        throw "Запущенный API не поддерживает сценарии документов. Журнал: $apiErrors"
    }

    Write-Host "API: $apiAddress/docs"
    Write-Host "Докозавр: $webAddress/"
    Write-Host 'Введите $ для выбора сценария или @ для упоминания прикреплённого документа.'
    Write-Host "Библиотека для проверки: $env:KANTKOD_LIBRARY"
    Write-Host 'Для остановки закройте окно запуска или нажмите Ctrl+C. Если CMD запросит подтверждение, введите Y.'
    Set-Location -LiteralPath $frontend
    & $node.Source $vite --host 127.0.0.1 --port 5173 --strictPort
    exit $LASTEXITCODE
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
} finally {
    if ($api -and !$api.HasExited) {
        # Python в venv может запустить Uvicorn в отдельном дочернем процессе.
        & "$env:SystemRoot\System32\taskkill.exe" /PID $api.Id /T /F | Out-Null
    }
}
