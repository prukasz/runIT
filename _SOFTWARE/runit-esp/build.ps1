# Builds the firmware (ESP32-S3, idf.ps1); prints the errors, warnings and the result. Usage: .\build.ps1 [reconfigure]
[string[]]$tasks = @($args) + 'build'
$out = & "$PSScriptRoot\idf.ps1" @tasks 2>&1 | Out-String -Stream
$out | Select-String "error:|warning:|Project build complete|CMake Error|FAILED|undefined reference|multiple definition|ninja: error|ESP-IDF v6.1 not found" | Select-Object -First 60
"exit=$LASTEXITCODE"
if ($LASTEXITCODE -ne 0) { $out | Select-Object -Last 25 }
