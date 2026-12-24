# MaxRouter uninstall for Windows (no Node needed).
# Everything MaxRouter owns on disk lives under
# %USERPROFILE%\.local\share\maxrouter\ (browser\, bug-monitor\,
# config\). This script deletes that one root folder, any legacy /
# previous folders, any folders pinned by MAXROUTER_BROWSER_DIR /
# MAXROUTER_CONFIG_DIR (including the bug-monitor sibling of a
# pinned "...\browser" root), and the native-messaging registry
# keys. Two things cannot live inside the folder and stay manual:
#   1. Chrome/Edge's own extension registration (browser profile):
#      remove the extension in chrome://extensions / edge://extensions.
#   2. The Magpie/OpenCode plugin registration (host config):
#      remove the plugin in the host, delete any extracted package.
#
# Safety contract (same as `maxrouter uninstall`):
#   - Dry run by default; -Confirm deletes. The dry run lists the
#     exact targets, env-pinned folders labelled with their variable.
#   - An empty or drive-root USERPROFILE is refused, so a missing
#     variable can never turn into a drive-rooted recursive delete.
#   - An env pin must be an absolute drive/UNC path, at least two
#     folders below the filesystem root, never the home folder
#     itself and never a parent of home or of a default MaxRouter
#     folder; anything else is refused by name, nothing deleted.
#   - Every target is validated (exists, is a folder, is not a
#     junction/symlink reparse point) BEFORE anything is deleted.
#   - A registry key is only reported removed when reg.exe actually
#     exited 0; an absent key is reported already absent, and any
#     other reg.exe failure stops the uninstall with a nonzero exit
#     before any folder is deleted.
#   - Any failure exits nonzero and never prints "uninstall
#     complete". Exit 0 means every planned target is gone (or was
#     already absent).
# Windows PowerShell 5.1 compatible.
# Usage: powershell -ExecutionPolicy Bypass -File uninstall-windows.ps1 [-Confirm]
param([switch]$Confirm)

$ErrorActionPreference = "Stop"

function Show-ManualSteps {
  Write-Host "Manual steps:"
  Write-Host "  - Remove the MaxRouter extension in chrome://extensions (edge://extensions on Edge)."
  Write-Host "  - Remove the MaxRouter plugin in Magpie/OpenCode; delete any extracted package/clone folder."
  Write-Host "  - Restart Chrome/Edge once."
}
function Fail([string]$Message) {
  Write-Host "ERROR: $Message"
  Show-ManualSteps
  exit 1
}
function Get-NormalizedPath([string]$Path) {
  $full = [System.IO.Path]::GetFullPath($Path)
  $root = [System.IO.Path]::GetPathRoot($full)
  if ($full.Length -gt $root.Length) { $full = $full.TrimEnd("\") }
  return $full
}
function Test-FullyQualified([string]$Path) {
  return ($Path -match "^[A-Za-z]:\\") -or ($Path -match "^\\\\[^\\]+\\[^\\]+")
}

# USERPROFILE guard: refuse empty/whitespace or drive-root values.
# Without this, "$env:USERPROFILE\.local\..." with an empty variable
# becomes the drive-rooted "\.local\..." and the recursive delete
# would run against whatever drive is current.
if ([string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
  Fail "USERPROFILE is empty; refusing to guess the home folder. Nothing was deleted. Run this script from your own Windows user session."
}
if (-not (Test-FullyQualified $env:USERPROFILE)) {
  Fail "USERPROFILE is not a fully qualified drive or UNC path; refusing a drive-rooted or relative delete. Nothing was deleted."
}
$HomeDir = Get-NormalizedPath $env:USERPROFILE
if ($HomeDir -eq [System.IO.Path]::GetPathRoot($HomeDir)) {
  Fail "USERPROFILE is the filesystem root; refusing to delete from it. Nothing was deleted."
}

$defaultDirs = @(
  "$HomeDir\.local\share\maxrouter",
  "$HomeDir\.local\share\opencode-multiverse-auth",
  "$HomeDir\.config\maxrouter",
  "$HomeDir\.config\opencode-multiverse-auth"
)
$keys = @(
  "HKCU\SOFTWARE\Google\Chrome\NativeMessagingHosts\com.maxrouter.browser",
  "HKCU\SOFTWARE\Microsoft\Edge\NativeMessagingHosts\com.maxrouter.browser"
)

function Assert-PinnedDirSafe([string]$Source, [string]$Value) {
  if ([string]::IsNullOrWhiteSpace($Value) -or -not (Test-FullyQualified $Value)) {
    Fail "$Source must be an absolute drive or UNC path; the pinned value was refused and nothing was deleted."
  }
  $resolved = Get-NormalizedPath $Value
  $root = [System.IO.Path]::GetPathRoot($resolved)
  $reason = $null
  if ($resolved -eq $root) {
    $reason = "the filesystem root"
  } else {
    $segments = @($resolved.Substring($root.Length) -split "\\" | Where-Object { $_ -ne "" })
    if ($segments.Count -lt 2) {
      $reason = "a shallow path fewer than two folders below the filesystem root"
    } elseif ($resolved -ieq $HomeDir) {
      $reason = "your home folder itself"
    } elseif ($HomeDir.StartsWith($resolved + "\", [System.StringComparison]::OrdinalIgnoreCase)) {
      $reason = "a parent folder of your home folder"
    } else {
      foreach ($protected in $defaultDirs) {
        if ($protected.StartsWith($resolved + "\", [System.StringComparison]::OrdinalIgnoreCase)) {
          $reason = "a parent folder of a default MaxRouter folder"
          break
        }
      }
    }
  }
  if ($reason) {
    Fail "$Source points at $resolved, which uninstall refuses to delete recursively ($reason). Move the pinned MaxRouter folder to its own deeper folder, or delete that folder manually after checking its contents. Nothing was deleted."
  }
  return $resolved
}

# Env-pinned roots enter the plan (labelled), safety-confined first.
$targets = @()
if ($env:MAXROUTER_BROWSER_DIR) {
  $pinnedBrowser = Assert-PinnedDirSafe "MAXROUTER_BROWSER_DIR" $env:MAXROUTER_BROWSER_DIR
  $targets += [pscustomobject]@{ Path = $pinnedBrowser; Source = "MAXROUTER_BROWSER_DIR" }
  if ((Split-Path -Leaf $pinnedBrowser) -ieq "browser") {
    $bugSibling = Assert-PinnedDirSafe "MAXROUTER_BROWSER_DIR (bug-monitor sibling)" `
      (Join-Path (Split-Path -Parent $pinnedBrowser) "bug-monitor")
    $targets += [pscustomobject]@{ Path = $bugSibling; Source = "MAXROUTER_BROWSER_DIR (bug-monitor sibling)" }
  }
}
if ($env:MAXROUTER_CONFIG_DIR) {
  $pinnedConfig = Assert-PinnedDirSafe "MAXROUTER_CONFIG_DIR" $env:MAXROUTER_CONFIG_DIR
  $targets += [pscustomobject]@{ Path = $pinnedConfig; Source = "MAXROUTER_CONFIG_DIR" }
}
foreach ($dir in $defaultDirs) {
  $targets += [pscustomobject]@{ Path = $dir; Source = "" }
}
# Dedupe exact repeats (a pin may name a default folder).
$seen = @{}
$plan = @()
foreach ($target in $targets) {
  $key = $target.Path.ToLowerInvariant()
  if (-not $seen.ContainsKey($key)) {
    $seen[$key] = $true
    $plan += $target
  }
}
function Format-Target($Target) {
  if ($Target.Source) { return "$($Target.Path) (pinned by $($Target.Source))" }
  return $Target.Path
}

if (-not $Confirm) {
  Write-Host "MaxRouter uninstall dry run (nothing deleted). Re-run with -Confirm to delete:"
  foreach ($target in $plan) { Write-Host "  $(Format-Target $target)" }
  foreach ($key in $keys) { Write-Host "  registry: $key" }
  Show-ManualSteps
  exit 0
}

# Preflight EVERY target before deleting anything: a junction,
# symlink or wrong-type folder late in the list must not leave a
# half-deleted install behind an error. All problems are named.
$present = @()
$alreadyAbsent = @()
$problems = @()
foreach ($target in $plan) {
  $item = $null
  try {
    $item = Get-Item -LiteralPath $target.Path -Force -ErrorAction Stop
  } catch {
    if ($_.FullyQualifiedErrorId -match "PathNotFound") {
      # A broken junction/symlink also reports PathNotFound; if the
      # parent folder still lists the name, the link itself is the
      # target and must be named, not silently left behind.
      $parent = Split-Path -Parent $target.Path
      $leaf = Split-Path -Leaf $target.Path
      $listed = $null
      if ($parent -and (Test-Path -LiteralPath $parent)) {
        $listed = Get-ChildItem -LiteralPath $parent -Force -ErrorAction SilentlyContinue |
          Where-Object { $_.Name -ieq $leaf } | Select-Object -First 1
      }
      if ($listed) {
        $problems += "$($target.Path) is a broken junction or symlink (reparse point)"
      } else {
        $alreadyAbsent += $target
      }
      continue
    }
    $problems += "$($target.Path) could not be inspected ($($_.Exception.Message))"
    continue
  }
  if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
    $problems += "$($target.Path) is a junction or symlink (reparse point)"
  } elseif (-not $item.PSIsContainer) {
    $problems += "$($target.Path) is not a folder"
  } else {
    # Ancestor and interior reparse points (release-audit hardening):
    # Remove-Item -Recurse through a junction ancestor or a link
    # inside the target could delete files outside MaxRouter folders.
    $reparse = $null
    $ancestor = Split-Path -Parent $target.Path
    while ($ancestor -and -not $reparse) {
      $ancestorItem = Get-Item -LiteralPath $ancestor -Force -ErrorAction SilentlyContinue
      if ($ancestorItem -and (($ancestorItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)) {
        $reparse = "ancestor $ancestor is a junction or symlink (reparse point)"
      }
      $next = Split-Path -Parent $ancestor
      if (-not $next -or $next -eq $ancestor) { break }
      $ancestor = $next
    }
    if (-not $reparse) {
      $inner = Get-ChildItem -LiteralPath $target.Path -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 } |
        Select-Object -First 1
      if ($inner) { $reparse = "contains a junction or symlink (reparse point): $($inner.FullName)" }
    }
    if ($reparse) {
      $problems += "$($target.Path) $reparse"
    } else {
      $present += $target
    }
  }
}
if ($problems.Count -gt 0) {
  Fail ("Unsafe uninstall target(s): " + ($problems -join "; ") +
    ". Remove the named target(s) manually, then run uninstall again. Nothing was deleted.")
}

$removed = @()
# Registry first: if reg.exe refuses, no folder has been deleted yet
# and the uninstall can simply be re-run after fixing the cause.
# Start-Process with redirected output keeps the exact exit code and
# message (native stderr under $ErrorActionPreference='Stop' would
# otherwise abort the script before the code could be checked).
foreach ($key in $keys) {
  $outFile = [System.IO.Path]::GetTempFileName()
  $errFile = [System.IO.Path]::GetTempFileName()
  try {
    $process = Start-Process -FilePath "reg.exe" `
      -ArgumentList @("delete", $key, "/f") -NoNewWindow -Wait -PassThru `
      -RedirectStandardOutput $outFile -RedirectStandardError $errFile
    $code = $process.ExitCode
    $output = ((Get-Content -LiteralPath $outFile -Raw -ErrorAction SilentlyContinue) +
      (Get-Content -LiteralPath $errFile -Raw -ErrorAction SilentlyContinue))
  } catch {
    $code = 1
    $output = $_.Exception.Message
  } finally {
    Remove-Item -LiteralPath $outFile, $errFile -Force -ErrorAction SilentlyContinue
  }
  if ($code -eq 0) {
    Write-Host "Removed registry key $key"
    $removed += "registry: $key"
  } elseif ($output -match "unable to find the specified registry") {
    Write-Host "Registry key already absent (nothing to delete): $key"
  } else {
    $detail = ($output -replace "\s+", " ").Trim()
    $already = ""
    if ($removed.Count -gt 0) { $already = " Already removed: " + ($removed -join ", ") + "." }
    Fail "reg.exe delete $key exited $code ($detail). The registry key was NOT removed and no folders were deleted yet.$already Fix the cause (for example run from your own Windows user session), then run uninstall again."
  }
}

# Deepest first, so a pinned folder nested inside another planned
# folder is deleted before its parent. Every delete is checked and
# verified gone; a failure names what is already removed.
$ordered = @($present | Sort-Object -Property { ($_.Path -split "\\").Count } -Descending)
foreach ($target in $ordered) {
  try {
    Remove-Item -LiteralPath $target.Path -Recurse -Force -ErrorAction Stop
  } catch {
    $already = ""
    if ($removed.Count -gt 0) { $already = " Already removed: " + ($removed -join ", ") + "." }
    Fail "Could not delete $($target.Path) ($($_.Exception.Message)).$already Close Chrome/Edge and Magpie, then run uninstall again; the dry run lists exactly what remains."
  }
  if (Test-Path -LiteralPath $target.Path) {
    $already = ""
    if ($removed.Count -gt 0) { $already = " Already removed: " + ($removed -join ", ") + "." }
    Fail "$($target.Path) is still present after deletion.$already Close Chrome/Edge and Magpie, then run uninstall again."
  }
  Write-Host "Deleted $(Format-Target $target)"
  $removed += $target.Path
}
if ($alreadyAbsent.Count -gt 0) {
  Write-Host "Already absent (nothing to delete):"
  foreach ($target in $alreadyAbsent) { Write-Host "  $(Format-Target $target)" }
}
Write-Host "MaxRouter uninstall complete."
Show-ManualSteps
exit 0
