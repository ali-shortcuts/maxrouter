# MaxRouter uninstall for Windows (no Node needed).
# Everything MaxRouter owns on disk lives under
# %USERPROFILE%\.local\share\maxrouter\ (browser\, bug-monitor\,
# config\). This script deletes that one root folder, any legacy /
# previous folders, and the native-messaging registry keys. Two
# things cannot live inside the folder and stay manual:
#   1. Chrome/Edge's own extension registration (browser profile):
#      remove the extension in chrome://extensions / edge://extensions.
#   2. The Magpie/OpenCode plugin registration (host config):
#      remove the plugin in the host, delete any extracted package.
# Usage: powershell -ExecutionPolicy Bypass -File uninstall-windows.ps1 [-Confirm]
param([switch]$Confirm)

$dirs = @(
  "$env:USERPROFILE\.local\share\maxrouter",
  "$env:USERPROFILE\.local\share\opencode-multiverse-auth",
  "$env:USERPROFILE\.config\maxrouter",
  "$env:USERPROFILE\.config\opencode-multiverse-auth"
)
$keys = @(
  "HKCU\SOFTWARE\Google\Chrome\NativeMessagingHosts\com.maxrouter.browser",
  "HKCU\SOFTWARE\Microsoft\Edge\NativeMessagingHosts\com.maxrouter.browser"
)

if (-not $Confirm) {
  Write-Host "MaxRouter uninstall dry run (nothing deleted). Re-run with -Confirm to delete:"
  $dirs | ForEach-Object { Write-Host "  $_" }
  $keys | ForEach-Object { Write-Host "  registry: $_" }
} else {
  foreach ($dir in $dirs) {
    if (Test-Path -LiteralPath $dir) {
      Remove-Item -LiteralPath $dir -Recurse -Force
      Write-Host "Deleted $dir"
    }
  }
  foreach ($key in $keys) {
    reg.exe delete $key /f 2>$null | Out-Null
    Write-Host "Removed registry key $key (missing key is already uninstalled)"
  }
  Write-Host "MaxRouter uninstall complete."
}
Write-Host "Manual steps:"
Write-Host "  - Remove the MaxRouter extension in chrome://extensions (edge://extensions on Edge)."
Write-Host "  - Remove the MaxRouter plugin in Magpie/OpenCode; delete any extracted package/clone folder."
Write-Host "  - Restart Chrome/Edge once."
