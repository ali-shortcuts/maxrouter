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
# Ownership marker for uninstall: stamp the config folder (and the
# one-root parent in the default layout) only while every entry is
# MaxRouter-shaped. A foreign or mixed pinned folder is never
# stamped, so uninstall keeps refusing to delete it recursively.
# Full-tree shape check (H63-9), mirroring owned-root.mjs and
# uninstall-windows.ps1: the marker is whole-tree proof at
# uninstall, so it is stamped only when every entry at any depth
# is MaxRouter-shaped for its place in the tree. Opaque subtrees
# are only a site profile directory (<site>\<uuid>\, a Chromium
# user-data-dir) and a self-update rollback backup
# (updates\backup-<version>-...\).
$script:StampVisited = 0
function Test-MaxRouterShapedTree($Dir, $Context, $Depth) {
  $knownFiles = @(".maxrouter-owned.json", ".maxrouter-migrated.json",
    "com.maxrouter.browser.json", "existing-browser.token",
    "maxrouter-native-host.bat", "maxrouter-native-host.sh",
    "maxrouter-existing-browser.reg", "maxrouter-bugs.jsonl",
    "maxrouter-bugs-summary.json", "maxrouter-bug-bundle.json",
    "browser.json", "connections.json", "accounts.json",
    "model-test-claims.json", "native-host-status.json",
    "installed-files.json", "last-check.json", "last-update.json",
    "mapping-profile.json", "update.lock")
  $siteIds = @("duckai", "g4f", "askai", "t3-chat", "gemma",
    "infinall", "arena", "deepseek")
  $knownDirs = @("browser", "bug-monitor", "config", "checkpoints",
    "diagnostics", "updates", "arena-switch") + $siteIds
  $uuidPattern = "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
  $entries = @(Get-ChildItem -LiteralPath $Dir -Force `
    -ErrorAction SilentlyContinue)
  if (-not $?) { return $false }
  foreach ($entry in $entries) {
    $script:StampVisited += 1
    if ($script:StampVisited -gt 100000) { return $false }
    if (($entry.Attributes -band
        [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
      return $false
    }
    if ($entry.PSIsContainer) {
      if ($Context -eq "site" -and $entry.Name -match $uuidPattern) {
        continue
      }
      if ($Context -eq "updates" -and
          $entry.Name -match "^backup-[0-9][0-9.]*-") { continue }
      $known = $false
      if ($Context -eq "checkpoints") {
        $known = $siteIds -contains $entry.Name
      } elseif ($Context -ne "checkpoint-site" -and
          $Context -ne "arena-switch") {
        $known = $knownDirs -contains $entry.Name
      }
      if (-not $known) { return $false }
      if ($Depth -ge 16) { return $false }
      $childContext = "generic"
      if ($Context -eq "checkpoints") {
        $childContext = "checkpoint-site"
      } elseif ($siteIds -contains $entry.Name) {
        $childContext = "site"
      } elseif (@("checkpoints", "arena-switch", "updates") `
          -contains $entry.Name) {
        $childContext = $entry.Name
      }
      if (-not (Test-MaxRouterShapedTree $entry.FullName `
          $childContext ($Depth + 1))) { return $false }
    } else {
      $known = $knownFiles -contains $entry.Name
      if (-not $known -and
          $entry.Name -match "^\.maxrouter-[a-z-]+\.lock(\..*\.stale){0,1}$") {
        $known = $true
      }
      if (-not $known -and
          $entry.Name -match "^(browser|connections|accounts)\.json\.lock$") {
        $known = $true
      }
      if (-not $known -and ($entry.Name -match "^\..*\.tmp$" -or
          $entry.Name -match "\.[0-9a-f-]{36}\.tmp$")) {
        $known = $true
      }
      if (-not $known -and $entry.Name -like "*.jsonl" -and
          $siteIds -contains
            $entry.Name.Substring(0, $entry.Name.Length - 6)) {
        $known = $true
      }
      if (-not $known -and $Context -eq "checkpoint-site" -and
          ($entry.Name -match ($uuidPattern.TrimEnd("$") +
            "\.json$") -or
           $entry.Name -match "^\.[0-9a-f-]{36}\.lock$")) {
        $known = $true
      }
      if (-not $known -and $Context -eq "arena-switch" -and
          $entry.Name -match "^[0-9a-f]{64}\.json$") {
        $known = $true
      }
      if (-not $known) { return $false }
    }
  }
  return $true
}
function Add-OwnedRootMarker([string]$Dir, [string]$Kind) {
  try {
    if (-not (Test-Path -LiteralPath $Dir -PathType Container)) { return }
    # Contents, not names (H26-1), over the whole tree (H63-9):
    # a pre-existing folder holding a foreign entry at any depth
    # is never stamped, or the stamp would make those foreign
    # contents a recursive-delete target at uninstall.
    $script:StampVisited = 0
    if (-not (Test-MaxRouterShapedTree $Dir "generic" 0)) { return }
    $marker = Join-Path $Dir ".maxrouter-owned.json"
    if (-not (Test-Path -LiteralPath $marker)) {
      $body = '{"owner":"maxrouter","version":1,"kind":"' + $Kind + '"}'
      [System.IO.File]::WriteAllText($marker, $body + "`n")
    }
  } catch { }
}
Add-OwnedRootMarker $ConfigDir "config"
$ConfigParent = Split-Path -Parent $ConfigDir
if ((Split-Path -Leaf $ConfigParent) -eq "maxrouter") {
  Add-OwnedRootMarker $ConfigParent "root"
}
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
