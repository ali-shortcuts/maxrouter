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
#     Confinement compares canonical forms, never raw strings:
#     extended-length, admin-share and trailing-dot spellings of
#     the home folder are refused like the plain spelling, and
#     device/stream forms are refused outright. Aliases only the
#     filesystem resolves (8.3 short names, subst/mapped drives,
#     junction ancestors) are re-checked in final-path form
#     before anything is deleted.
#   - A pinned folder is deleted only with ownership proof (the
#     .maxrouter-owned.json marker, strong MaxRouter-shaped legacy
#     contents over the whole tree recursive delete would remove,
#     or empty); a pin naming Documents is refused (H63-9: the
#     proof once stopped two levels down, so a foreign file at
#     browser\<site>\keep.txt was deleted on legacy evidence).
#     The fixed default folders are MaxRouter's namespace by path.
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
function Get-CanonicalWindowsPath([string]$Path) {
  # Fold provable alias forms to the plain drive/UNC form; return
  # $null for device/stream forms and ambiguous dot/space-only
  # segments that name no provable plain folder. Mirrors
  # canonicalWindowsPath in src/browser/owned-root.mjs (bug hunt
  # cycle 68, H67-4): ".. " is the parent segment (Windows strips
  # the trailing space), never an erased segment.
  $folded = $Path -replace "/", "\"
  if ($folded -match "^\\\\\x3f\\(.*)$") {
    $rest = $Matches[1]
    if ($rest -match "^[A-Za-z]:\\") { $folded = $rest }
    elseif ($rest -match "^UNC\\") { $folded = "\\" + $rest.Substring(4) }
    else { return $null }
  } elseif ($folded -match "^\\\\\.\\") {
    return $null
  }
  $head = $null
  $rest = $null
  if ($folded -match "^([A-Za-z]:)\\(.*)$") {
    $head = $Matches[1] + "\"
    $rest = $Matches[2]
  } elseif ($folded -match "^\\\\([^\\]+)\\([^\\]+)(\\.*){0,1}$") {
    $rawServer = $Matches[1]
    $rawShare = $Matches[2]
    $tail = $Matches[3]
    # The UNC server/share head folds like any other segment:
    # "\\localhost.\C$ \Users\..." is the admin-share spelling of
    # "C:\Users\...", and a server/share stripping to "", "." or
    # ".." names no plain share and is refused, never erased.
    $server = $rawServer -replace "[. ]+$", ""
    $shareName = $rawShare -replace "[. ]+$", ""
    if ($server -eq "" -or $shareName -eq "" -or
        $server -eq "." -or $server -eq ".." -or
        $shareName -eq "." -or $shareName -eq ".." -or
        $server.Contains(":") -or $shareName.Contains(":")) {
      return $null
    }
    $rest = ""
    if ($tail) { $rest = $tail.TrimStart("\") }
    $serverKey = $server.ToLowerInvariant()
    if ($shareName -match "^([A-Za-z])\$$" -and
        ($serverKey -eq "localhost" -or $serverKey -eq "127.0.0.1" -or
         ($env:COMPUTERNAME -and
          $serverKey -eq $env:COMPUTERNAME.ToLowerInvariant()))) {
      # Admin share on this machine: \\localhost\C$\Users\... is
      # C:\Users\... under another name.
      $head = $Matches[1].ToUpperInvariant() + ":\"
    } else {
      $head = "\\" + $server + "\" + $shareName + "\"
    }
  } else {
    return $folded
  }
  $segments = @()
  foreach ($raw in ($rest -split "\\")) {
    if ($raw -eq "") { continue }
    if ($raw.Contains(":")) { return $null }
    # Dot segments are recognised BEFORE the trailing-dot/space
    # strip, with only trailing spaces removed, so ". " is "." and
    # ".. " pops the parent. Stripping dots first turned ".. "
    # into "" and silently erased the parent step (H67-4).
    $dotForm = $raw -replace " +$", ""
    if ($dotForm -eq ".") { continue }
    if ($dotForm -eq "..") {
      if ($segments.Count -eq 1) { $segments = @() }
      elseif ($segments.Count -gt 1) {
        $segments = @($segments[0..($segments.Count - 2)])
      }
      continue
    }
    $segment = $raw -replace "[. ]+$", ""
    # A segment of only dots/spaces that is not "." or ".." above
    # ("...", ".. .", ". .", spaces only) strips to nothing; what
    # folder it names is not provable, so refuse the whole path
    # instead of erasing the segment and judging a different one.
    if ($segment -eq "") { return $null }
    $segments += $segment
  }
  return $head + ($segments -join "\")
}
function Get-NormalizedPath([string]$Path) {
  $canonical = Get-CanonicalWindowsPath $Path
  if ($null -eq $canonical) { return $null }
  $full = [System.IO.Path]::GetFullPath($canonical)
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
if ($null -eq $HomeDir) {
  Fail "USERPROFILE is a device-namespace or ambiguous dot/space-segment path (innerStage=uninstall-home-unfoldable); refusing to delete from it. Nothing was deleted. Next step: run this script from your own Windows user session, where USERPROFILE names your home folder in plain form."
}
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
  if ($null -eq $resolved) {
    Fail "$Source points at a device-namespace, alternate-data-stream or ambiguous dot/space-segment path, which uninstall refuses to delete recursively (innerStage=uninstall-pin-unfoldable; why: the folder it names cannot be proven from the string, so confinement must not judge a different folder; next step: pin MaxRouter to a plain deeper folder without device, stream or dot/space-only segments, or delete that folder manually after checking its contents). Nothing was deleted."
  }
  $root = [System.IO.Path]::GetPathRoot($resolved)
  $reason = $null
  if ($resolved -eq $root) {
    $reason = "the filesystem root"
  } else {
    # Depth counts folders below the root only: the drive letter
    # and the UNC server/share are not folders (H49-4).
    $segments = @()
    if ($resolved.Length -gt $root.Length) {
      $segments = @($resolved.Substring($root.Length) -split "\\" | Where-Object { $_ -ne "" })
    }
    if ($segments.Count -lt 2) {
      $reason = "a shallow path only $($segments.Count) folder(s) below the filesystem root; at least two are required (innerStage=uninstall-pin-shallow; next step: pin MaxRouter to its own deeper folder)"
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

# Final-path canonical form through the filesystem: resolves 8.3
# short names, subst/mapped drives and junction ancestors that no
# string check can see. Returns $null when the form cannot be
# proven; preflight then refuses rather than guessing.
function Get-FinalPath([string]$Path) {
  try {
    if (-not ("MaxRouterFinalPath" -as [type])) {
      Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class MaxRouterFinalPath {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern IntPtr CreateFile(string name, uint access,
    uint share, IntPtr security, uint creation, uint flags,
    IntPtr template);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern uint GetFinalPathNameByHandle(IntPtr handle,
    StringBuilder buffer, uint length, uint flags);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr handle);
  public static string Resolve(string path) {
    IntPtr handle = CreateFile(path, 0, 7, IntPtr.Zero, 3,
      0x02000000, IntPtr.Zero);
    if (handle == new IntPtr(-1)) return null;
    try {
      StringBuilder buffer = new StringBuilder(1024);
      uint length = GetFinalPathNameByHandle(handle, buffer,
        (uint)buffer.Capacity, 0);
      if (length == 0) return null;
      if (length >= buffer.Capacity) {
        buffer = new StringBuilder((int)length + 1);
        length = GetFinalPathNameByHandle(handle, buffer,
          (uint)buffer.Capacity, 0);
        if (length == 0) return null;
      }
      return buffer.ToString();
    } finally { CloseHandle(handle); }
  }
}
"@
    }
    $final = [MaxRouterFinalPath]::Resolve($Path)
    if (-not $final) { return $null }
    return Get-NormalizedPath $final
  } catch {
    return $null
  }
}

# Ownership proof for a pinned folder, mirroring owned-root.mjs:
# empty, a valid .maxrouter-owned.json marker (stamped only into
# a full-tree-shaped root, so it is whole-tree proof), or strong
# legacy contents evidence with no foreign entry anywhere in
# the tree (H63-9).
$script:SiteIds = @("duckai", "g4f", "askai", "t3-chat", "gemma",
  "infinall", "arena", "deepseek")
$script:UniqueFiles = @(".maxrouter-owned.json",
  ".maxrouter-migrated.json", "com.maxrouter.browser.json",
  "existing-browser.token", "maxrouter-native-host.bat",
  "maxrouter-native-host.sh", "maxrouter-existing-browser.reg",
  "maxrouter-bugs.jsonl", "maxrouter-bugs-summary.json",
  "maxrouter-bug-bundle.json")
$script:ConfigFiles = @("browser.json", "connections.json",
  "accounts.json", "model-test-claims.json",
  "native-host-status.json", "installed-files.json",
  "last-check.json", "last-update.json")
function Test-KnownEntry($Entry) {
  $name = $Entry.Name
  if ($Entry.PSIsContainer) {
    return (@("browser", "bug-monitor", "config", "checkpoints",
      "diagnostics", "updates", "arena-switch") +
      $script:SiteIds) -contains $name
  }
  if (($script:UniqueFiles + $script:ConfigFiles +
      @("mapping-profile.json", "update.lock")) -contains $name) {
    return $true
  }
  if ($name -match "^\.maxrouter-[a-z-]+\.lock(\..*\.stale){0,1}$") {
    return $true
  }
  if ($name -match "^(browser|connections|accounts)\.json\.lock$") {
    return $true
  }
  if ($name -match "^\..*\.tmp$" -or
      $name -match "\.[0-9a-f-]{36}\.tmp$") { return $true }
  if ($name -like "*.jsonl" -and
      $script:SiteIds -contains $name.Substring(0, $name.Length - 6)) {
    return $true
  }
  return $false
}
# Full-tree shape proof (H63-9), mirroring owned-root.mjs: every
# entry recursive delete would remove must be MaxRouter-shaped
# for its place in the tree. Opaque subtrees are only the ones
# MaxRouter fills with arbitrary names: a site profile directory
# (<site>\<uuid>\, a Chromium user-data-dir) and a self-update
# rollback backup (updates\backup-<version>-...\). checkpoints\
# holds <site>\<checkpointId>.json, arena-switch\ holds
# <profileHash>.json. A reparse point anywhere in the proved
# tree is foreign. Depth/entry bounds make an unprovable tree
# refuse, never guess.
$script:ProofVisited = 0
function Test-TreeKnown($Dir, $Context, $Depth) {
  $entries = @(Get-ChildItem -LiteralPath $Dir -Force `
    -ErrorAction SilentlyContinue)
  if (-not $?) { return $false }
  $uuidPattern = "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
  foreach ($entry in $entries) {
    $script:ProofVisited += 1
    if ($script:ProofVisited -gt 100000) { return $false }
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
        $known = $script:SiteIds -contains $entry.Name
      } elseif ($Context -ne "checkpoint-site" -and
          $Context -ne "arena-switch") {
        $known = Test-KnownEntry $entry
      }
      if (-not $known) { return $false }
      if ($Depth -ge 16) { return $false }
      $childContext = "generic"
      if ($Context -eq "checkpoints") {
        $childContext = "checkpoint-site"
      } elseif ($script:SiteIds -contains $entry.Name) {
        $childContext = "site"
      } elseif (@("checkpoints", "arena-switch", "updates") `
          -contains $entry.Name) {
        $childContext = $entry.Name
      }
      if (-not (Test-TreeKnown $entry.FullName $childContext `
          ($Depth + 1))) { return $false }
    } else {
      $known = Test-KnownEntry $entry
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
function Test-SubdirArtifact($DirEntry) {
  $inner = @(Get-ChildItem -LiteralPath $DirEntry.FullName `
    -Force -ErrorAction SilentlyContinue)
  $innerConfig = @($inner | Where-Object {
    -not $_.PSIsContainer -and
    $script:ConfigFiles -contains $_.Name })
  if ($innerConfig.Count -ge 2) { return $true }
  $uuidPattern = "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
  foreach ($child in $inner) {
    if (-not $child.PSIsContainer -and
        $script:UniqueFiles -contains $child.Name) { return $true }
    if (-not $child.PSIsContainer -and
        $child.Name -like "*.jsonl" -and
        $script:SiteIds -contains
          $child.Name.Substring(0, $child.Name.Length - 6)) {
      return $true
    }
    if ($child.PSIsContainer -and
        $script:SiteIds -contains $child.Name) {
      $profiles = @(Get-ChildItem -LiteralPath $child.FullName `
        -Force -ErrorAction SilentlyContinue)
      foreach ($profile in $profiles) {
        if ($profile.PSIsContainer -and
            $profile.Name -match $uuidPattern) { return $true }
      }
    }
  }
  return $false
}
function Test-OwnedRoot([string]$Path) {
  $entries = @(Get-ChildItem -LiteralPath $Path -Force `
    -ErrorAction SilentlyContinue)
  if ($entries.Count -eq 0) { return $true }
  $marker = Join-Path $Path ".maxrouter-owned.json"
  $markerItem = Get-Item -LiteralPath $marker -Force `
    -ErrorAction SilentlyContinue
  if ($markerItem -and -not $markerItem.PSIsContainer -and
      ($markerItem.Attributes -band
        [System.IO.FileAttributes]::ReparsePoint) -eq 0 -and
      $markerItem.Length -le 4096) {
    try {
      $parsed = Get-Content -LiteralPath $marker -Raw `
        -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
      if ($parsed.owner -eq "maxrouter" -and
          $parsed.version -eq 1 -and $parsed.kind) { return $true }
    } catch { }
  }
  $script:ProofVisited = 0
  if (-not (Test-TreeKnown $Path "generic" 0)) { return $false }
  $names = @($entries | ForEach-Object { $_.Name })
  foreach ($name in $names) {
    if ($script:UniqueFiles -contains $name) { return $true }
  }
  $configCount = @($names | Where-Object {
    $script:ConfigFiles -contains $_ }).Count
  if ($configCount -ge 2) { return $true }
  $uuidPattern = "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
  foreach ($entry in $entries) {
    if ($entry.PSIsContainer -and
        $script:SiteIds -contains $entry.Name) {
      $inner = @(Get-ChildItem -LiteralPath $entry.FullName `
        -Force -ErrorAction SilentlyContinue)
      foreach ($child in $inner) {
        if ($child.PSIsContainer -and
            $child.Name -match $uuidPattern) { return $true }
      }
    }
  }
  $layout = @($entries | Where-Object {
    $_.PSIsContainer -and
    @("browser", "bug-monitor", "config") -contains $_.Name })
  foreach ($dirEntry in $layout) {
    if (Test-SubdirArtifact $dirEntry) { return $true }
  }
  $siteLogs = @($names | Where-Object {
    $_ -like "*.jsonl" -and
    $script:SiteIds -contains $_.Substring(0, $_.Length - 6) })
  if ($siteLogs.Count -ge 1) { return $true }
  foreach ($entry in $entries) {
    if ($entry.PSIsContainer -and
        @("checkpoints", "diagnostics") -contains $entry.Name) {
      $inner = @(Get-ChildItem -LiteralPath $entry.FullName `
        -Force -ErrorAction SilentlyContinue)
      foreach ($child in $inner) {
        if ($child.PSIsContainer -and
            $script:SiteIds -contains $child.Name) { return $true }
        if (-not $child.PSIsContainer -and
            $child.Name -like "*.jsonl" -and
            $script:SiteIds -contains
              $child.Name.Substring(0, $child.Name.Length - 6)) {
          return $true
        }
      }
    }
  }
  return $false
}

# Preflight EVERY target before deleting anything: a junction,
# symlink or wrong-type folder late in the list must not leave a
# half-deleted install behind an error. All problems are named.
$present = @()
$alreadyAbsent = @()
$problems = @()
$canonicalHome = Get-FinalPath $HomeDir
if (-not $canonicalHome) { $canonicalHome = $HomeDir }
$canonicalDefaults = @()
foreach ($dir in $defaultDirs) {
  $final = Get-FinalPath $dir
  if ($final) { $canonicalDefaults += $final }
  else {
    $relative = $dir.Substring($HomeDir.Length).TrimStart("\")
    $canonicalDefaults += Join-Path $canonicalHome $relative
  }
}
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
      # Canonical confinement in final-path form (8.3, subst and
      # junction aliases) plus ownership proof for pinned folders.
      $problemsBefore = $problems.Count
      $final = Get-FinalPath $target.Path
      if (-not $final) {
        $problems += "$($target.Path) could not be canonicalized through the filesystem"
      } else {
        $finalRoot = [System.IO.Path]::GetPathRoot($final)
        # Recount depth below the filesystem root (H49-4): the
        # drive root and the UNC share root are sliced off first,
        # so C:\evil and \\server\share\evil count one folder,
        # never two or three.
        $finalSegments = @()
        if ($final.Length -gt $finalRoot.Length) {
          $finalSegments = @($final.Substring($finalRoot.Length) `
            -split "\\" | Where-Object { $_ -ne "" })
        }
        if ($final -ieq $finalRoot.TrimEnd("\") -or
            $finalSegments.Count -lt 2) {
          $problems += "$($target.Path) resolves to $final, the filesystem root or a shallow path only $($finalSegments.Count) folder(s) below the filesystem root; at least two are required (path alias; innerStage=uninstall-preflight-shallow-alias; why: the drive letter and UNC server/share do not count as folders; next step: move the pinned MaxRouter folder to its own deeper folder, or delete this folder manually after checking its contents)"
        } elseif ($final -ieq $canonicalHome) {
          $problems += "$($target.Path) resolves to $final, your home folder itself (path alias; innerStage=uninstall-preflight-alias; next step: fix the pin to name the real MaxRouter folder)"
        } elseif ($canonicalHome.StartsWith($final + "\",
            [System.StringComparison]::OrdinalIgnoreCase)) {
          $problems += "$($target.Path) resolves to $final, a parent folder of your home folder (path alias; innerStage=uninstall-preflight-alias; next step: fix the pin to name the real MaxRouter folder)"
        } else {
          foreach ($protected in $canonicalDefaults) {
            if ($protected.StartsWith($final + "\",
                [System.StringComparison]::OrdinalIgnoreCase)) {
              $problems += "$($target.Path) resolves to $final, a parent folder of a default MaxRouter folder (path alias; innerStage=uninstall-preflight-alias; next step: fix the pin to name the real MaxRouter folder)"
              break
            }
          }
        }
      }
      $isDefault = $false
      foreach ($dir in $defaultDirs) {
        if ($target.Path -ieq $dir) { $isDefault = $true }
      }
      if (-not $isDefault -and -not (Test-OwnedRoot $target.Path)) {
        $problems += "$($target.Path) has no MaxRouter ownership proof (no .maxrouter-owned.json marker and no strong MaxRouter-shaped contents; innerStage=ownership-proof-contents; why: ownership proof must cover the whole tree recursive delete would remove, and an entry in it is not MaxRouter-shaped or no MaxRouter-specific artifact is present; where: $($target.Path)); a pinned folder is only deleted when it is a MaxRouter-owned root, so next step: check the pin names the real MaxRouter folder or delete this folder manually after checking its contents"
      }
      if ($problems.Count -eq $problemsBefore) {
        $present += $target
      }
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
