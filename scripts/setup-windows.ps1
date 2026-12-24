# MaxRouter one-time Windows setup helper (existing-browser mode).
# Guided, step by step. Chrome/Edge cannot install an extension for
# you: the Load unpacked click is manual, this script walks you
# through it and does everything else. No cookie, token or password
# is read or shown. Keep the MaxRouter folder where it is afterwards.
param(
  [ValidateSet("chrome", "edge")]
  [string]$Browser = "chrome",
  # CI/automation only: no prompts, Explorer, clipboard, registry
  # launch or ping. The manual Load unpacked, registry Yes, browser
  # restart and ping steps are printed as still-owed instead of
  # being performed or faked. Interactive use is unchanged.
  [switch]$NonInteractive
)
$ErrorActionPreference = "Stop"
$Browser = $Browser.ToLowerInvariant()
$PackageRoot = Split-Path -Parent $PSScriptRoot
$ExtensionFolder = Join-Path $PackageRoot "extension"
$ExtensionsPage = if ($Browser -eq "edge") { "edge://extensions" } else { "chrome://extensions" }
$BrowserName = if ($Browser -eq "edge") { "Microsoft Edge" } else { "Google Chrome" }

function Step($Text) { Write-Host ""; Write-Host $Text -ForegroundColor Cyan }
function Pause-Step($Text) {
  if ($NonInteractive) { Write-Host "(non-interactive: $Text -- manual step still owed)"; return }
  Read-Host "$Text Press Enter when done" | Out-Null
}

Write-Host "MaxRouter one-time setup for $BrowserName"
Write-Host "Extension folder: $ExtensionFolder"

# 0. Node.js is required for setup and the native host.
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Node.js is not installed yet. MaxRouter needs Node.js 20 or newer (Magpie itself is fine; this is the missing piece outside Magpie)."
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    $answer = if ($NonInteractive) { "" } else { Read-Host "Install Node.js LTS now with winget? Type Y and press Enter (anything else stops)" }
    if ($answer -match "^[Yy]") {
      winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
      $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
    }
  }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "Node.js still not found. An already-open PowerShell keeps the old PATH: close it, open a NEW PowerShell, then run this script again. Or install first:"
    Write-Host "  winget install --id OpenJS.NodeJS.LTS -e"
    Write-Host "Or install Node.js LTS from https://nodejs.org"
    exit 1
  }
}
$NodeMajor = [int]((node --version) -replace "^v(\d+).*", '$1')
if ($NodeMajor -lt 20) { Write-Host "Node.js 20 or newer is required (found $(node --version)). Install Node.js LTS, open a NEW PowerShell, run this script again."; exit 1 }
# Runtime dependencies (extracted tarball has no node_modules; a
# partial node_modules also reinstalls: an interrupted install can
# leave one dependency folder present but empty, or the second
# dependency missing entirely, so both package.json files must
# exist before the install is skipped).
$DepsReady = (Test-Path (Join-Path $PackageRoot "node_modules\playwright-core\package.json")) -and (Test-Path (Join-Path $PackageRoot "node_modules\@modelcontextprotocol\sdk\package.json"))
if (-not $DepsReady) {
  Step "Installing MaxRouter runtime dependencies (one time)..."
  if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    Write-Host "npm.cmd was not found next to Node.js, so dependencies cannot be installed. Reinstall Node.js LTS (it includes npm), open a NEW PowerShell, then run this script again."
    exit 1
  }
  npm.cmd install --prefix $PackageRoot --omit=dev --ignore-scripts --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { Write-Host "npm install failed. Check your internet and run this script again."; exit 1 }
}

# 1. Manual Load unpacked: copy the exact folder path, open Explorer
# on it, and tell the owner exactly what to click.
Step "STEP 1 of 4 - Load the extension in your already-open $BrowserName"
Write-Host "1. In $BrowserName open: $ExtensionsPage"
Write-Host "2. Turn ON 'Developer mode' (top right)."
Write-Host "3. Click 'Load unpacked'."
Write-Host "4. Select this folder (already copied to your clipboard):"
Write-Host "   $ExtensionFolder"
if ($NonInteractive) {
  Write-Host "(non-interactive: clipboard and Explorer skipped; Load unpacked is a manual step still owed)"
} else {
  try { Set-Clipboard -Value $ExtensionFolder } catch { Write-Host "(Clipboard unavailable; copy the folder path above by hand.)" }
  try { Start-Process explorer.exe -ArgumentList "`"$ExtensionFolder`"" } catch { Write-Host "(Explorer could not be opened; open the folder path above by hand.)" }
}
Write-Host "The card must say 'MaxRouter Existing Browser' with ID ibpmmkagcnggbcpcfpabebjlmcnlfebj. If there is no such card, the extension is not loaded yet: repeat Load unpacked with the folder above."
Pause-Step "Done loading the extension?"

# 2. Native-host setup for the same browser.
Step "STEP 2 of 4 - Registering the connection for $BrowserName..."
node (Join-Path $PackageRoot "scripts\setup-existing-browser.mjs") --browser $Browser
if ($LASTEXITCODE -ne 0) { Write-Host "Setup did not finish. Read the message above and run this script again."; exit 1 }

# 3. Registry confirmation (Windows, once).
$ConfigDir = if ($env:MAXROUTER_CONFIG_DIR) { $env:MAXROUTER_CONFIG_DIR } else { Join-Path $env:USERPROFILE ".local\share\maxrouter\config" }
$RegFile = Join-Path $ConfigDir "maxrouter-existing-browser.reg"
Step "STEP 3 of 4 - Confirm the registry file"
if (Test-Path $RegFile) {
  Write-Host "A confirmation window opens for: $RegFile"
  Write-Host "Click Yes. This registers only for your own Windows user."
  if ($NonInteractive) { Write-Host "(non-interactive: registry file not launched; the Yes click is a manual step still owed)" }
  else { try { Start-Process $RegFile } catch { Write-Host "(The registry file could not be opened automatically; double-click it by hand and click Yes: $RegFile)" } }
  Pause-Step "Clicked Yes?"
} else {
  Write-Host "Registry file not found at $RegFile - setup output above names the exact file; double-click it and click Yes."
  Pause-Step "Done?"
}

# 4. Full browser restart, then verify with ping.
Step "STEP 4 of 4 - Restart $BrowserName fully, then verify"
Write-Host "Close ALL $BrowserName windows completely, reopen it, and keep that one browser open."
Write-Host "If $BrowserName keeps running in the background (system tray icon), right-click that icon and choose Exit first; closing one window is not a full restart."
Pause-Step "Browser reopened?"
if ($NonInteractive) {
  Write-Host "Non-interactive setup finished: native-host files are written under $ConfigDir."
  Write-Host "Still owed manually: Load unpacked, registry Yes, full browser restart, then: node bin\maxrouter.mjs existing-browser ping"
  exit 0
}
node (Join-Path $PackageRoot "bin\maxrouter.mjs") existing-browser ping
if ($LASTEXITCODE -ne 0) {
  Write-Host "Ping did not connect yet. Keep $BrowserName open, check the extension is enabled on $ExtensionsPage, then run this script again."
  exit 1
}
Write-Host ""
Write-Host "Connected. Now close and reopen Magpie (not the browser), then Connect a site." -ForegroundColor Green
Write-Host "Do not move or delete this folder: $PackageRoot"
