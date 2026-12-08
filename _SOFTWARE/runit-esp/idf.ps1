# Runs idf.py on the firmware for one target, with ESP-IDF found on this machine (no path of one machine here).
#   .\idf.ps1 [-Target esp32s3|esp32] [-Port COM5|auto] [idf.py actions...]      default: esp32s3, auto, build
#   .\idf.ps1 -Target esp32 build flash monitor
# ESP-IDF v6.1, found in this order: a shell where it is active already; an install by the Espressif Installation
# Manager (its activation script in IDF_TOOLS_PATH or C:\Espressif\tools); IDF_PATH's export.ps1 (the classic
# installer). Each target has its build folder and its sdkconfig, in git: esp32s3 build\ and sdkconfig.esp32s3 (as
# build.ps1 and the ESP-IDF extension), esp32 build_esp32\ and sdkconfig.esp32.
[CmdletBinding(PositionalBinding = $false)]
param(
    [ValidateSet('esp32s3', 'esp32')][string]$Target = 'esp32s3',
    [string]$Port = 'auto',
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Actions
)
$ErrorActionPreference = 'Stop'
if (-not $Actions) { $Actions = @('build') }
Remove-Item Env:MSYSTEM -ErrorAction SilentlyContinue  # started from Git Bash: idf.py refuses an MSYS environment

# Active: IDF_PATH, and the toolchain on PATH (a python on PATH alone may be another one).
function Test-Idf {
    $env:IDF_PATH -and (Test-Path "$env:IDF_PATH\tools\idf.py") -and (Get-Command xtensa-esp-elf-gcc -ErrorAction SilentlyContinue)
}

if (-not (Test-Idf)) {
    $roots = @($env:IDF_TOOLS_PATH, 'C:\Espressif\tools') | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique
    $eim = $roots | ForEach-Object { Get-ChildItem $_ -Filter 'Microsoft.v*.PowerShell_profile.ps1' -ErrorAction SilentlyContinue } |
        Sort-Object @{ Expression = { $_.Name -like 'Microsoft.v6.1.*' }; Descending = $true }, @{ Expression = 'Name'; Descending = $true } |
        Select-Object -First 1
    if ($eim) {
        Write-Host "ESP-IDF: $($eim.FullName)"
        . $eim.FullName | Out-Null
    } elseif ($env:IDF_PATH -and (Test-Path "$env:IDF_PATH\export.ps1")) {
        Write-Host "ESP-IDF: $env:IDF_PATH\export.ps1"
        . "$env:IDF_PATH\export.ps1" | Out-Null
    }
}
if (-not (Test-Idf)) {
    Write-Error "ESP-IDF v6.1 not found: install it with the Espressif Installation Manager (EIM), or set IDF_PATH to its folder."
}

$build = @{
    esp32s3 = @('-B', (Join-Path $PSScriptRoot 'build'), "-DSDKCONFIG=$(Join-Path $PSScriptRoot 'sdkconfig.esp32s3')")
    esp32   = @('-B', (Join-Path $PSScriptRoot 'build_esp32'), "-DSDKCONFIG=$(Join-Path $PSScriptRoot 'sdkconfig.esp32')")
}[$Target]
$portArgs = if ($Port -and $Port -ne 'auto') { @('-p', $Port) } else { @() }
$ErrorActionPreference = 'Continue'  # Windows PowerShell 5.1 takes idf.py's stderr lines for errors: its exit code tells
$python = if ($env:IDF_PYTHON_ENV_PATH) { Join-Path $env:IDF_PYTHON_ENV_PATH 'Scripts\python.exe' } else { 'python' }
& $python (Join-Path $env:IDF_PATH 'tools\idf.py') -C $PSScriptRoot @build "-DIDF_TARGET=$Target" @portArgs @Actions
exit $LASTEXITCODE
