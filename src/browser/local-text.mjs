// Bound local configuration reads before buffering/decoding. Not a transport.
import { openSync, closeSync, fstatSync, lstatSync, readSync, constants } from "node:fs"
import { rename as fsRename } from "node:fs/promises"
import { dirname, posix, win32 } from "node:path"
import { homedir } from "node:os"
import { spawnSync } from "node:child_process"

// Environment-named local directories (config/profile roots, and the
// home they are derived from) must be absolute: a relative value
// resolves against the host process working directory, so a project
// checkout the host was launched in could supply the browser.json
// (executablePath/selectors) or the profile root merely by being the
// cwd. Same rationale as the absolute-executablePath rule. The
// variable names are named; the value is never echoed.
// The platform parameter, not the host OS, decides what "absolute"
// means and which separators apply: a win32 home ("C:\\Users\\Ali")
// simulated on POSIX is absolute, and a POSIX home simulated on
// Windows must not be re-rooted with backslashes. Callers that touch
// the real filesystem pass their platform through; the default is
// the host platform, preserving existing host-only behaviour.
// On Windows, isAbsolute() alone is not enough: a rooted but
// driveless value ("\mr\browser", "/tmp", "/") and a drive-relative
// value ("C:mr\browser") both resolve against the host process's
// current drive/directory, so the same env value names different
// folders depending on where the host was launched. Only a fully
// qualified drive path (C:\... or C:/...) or a UNC path
// (\\server\share\...) is cwd-independent. Extended-length forms
// (\\?\C:\..., \\?\UNC\server\share\...) are fully qualified too.
export function isFullyQualifiedWindowsPath(value) {
  return typeof value === "string" && (
    /^[A-Za-z]:[\\/]/.test(value)
    || /^\\\\\?\\[A-Za-z]:[\\/]/.test(value)
    || /^\\\\\?\\UNC\\[^\\/]+\\[^\\/]+/i.test(value)
    || /^\\\\[^\\/]+\\[^\\/]+/.test(value)
    || /^\/\/[^/]+\/[^/]+/.test(value))
}
// Note: absoluteEnvPath itself keeps the platform-parameter
// simulation contract (a win32-simulated fixture home may be
// POSIX-shaped on a POSIX host). Callers that delete recursively
// (uninstall pins, and the uninstall home on a real Windows host)
// additionally require isFullyQualifiedWindowsPath above.
export function absoluteEnvPath(value, names, platform = process.platform) {
  const pathApi = platform === "win32" ? win32 : posix
  if (typeof value !== "string" || !value || !pathApi.isAbsolute(value)
    || /[\u0000-\u001f\u007f]/.test(value))
    throw new Error(`INVALID_BROWSER_ENV_PATH: ${names} must be an absolute path; relative paths are refused and the value is not shown`)
  return value
}

// One canonical home for every MaxRouter root (setup, CLI, host,
// native host, profiles, bug-monitor, config and uninstall):
// Windows uses USERPROFILE (a stray HOME from Git Bash/MSYS must not
// split profiles, token, bug output or the uninstall plan away from
// the folders the rest of MaxRouter uses), POSIX uses HOME; the
// other variable is only the fallback when the platform variable is
// absent, and homedir() is the last resort. This lives in this leaf
// module so profiles/uninstall can use it without an import cycle
// through existing-browser/bug-monitor; existing-browser re-exports
// it under the same name it always had.
export function maxrouterHome(env = process.env, platform = process.platform) {
  const value = platform === "win32"
    ? env?.USERPROFILE || env?.HOME
    : env?.HOME || env?.USERPROFILE
  return value || homedir()
}

/**
 * Atomic replace rename with bounded Windows retry. On Windows,
 * rename-over-existing fails EPERM/EBUSY/EACCES while the target or
 * temp file is briefly held open (a concurrent reader, antivirus
 * scan, search indexer); POSIX rename has no such transient. The
 * retry keeps the same temp->target atomic replace — it never
 * deletes the target first, so a crash mid-retry still leaves
 * either the old or the new complete file. Non-Windows and
 * non-transient errors fail immediately.
 */
export async function renameAtomic(from, to, {
  platform = process.platform, renameImpl = fsRename,
  sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms))
} = {}) {
  const delays = [10, 25, 50, 100, 200, 400]
  for (let attempt = 0; ; attempt++) {
    try { return await renameImpl(from, to) } catch (error) {
      if (platform !== "win32" || attempt >= delays.length
        || !["EPERM", "EBUSY", "EACCES"].includes(error?.code))
        throw error
      await sleepImpl(delays[attempt])
    }
  }
}

// Config-trust verification (reaudit H1). browser.json can name an
// executablePath and selectors, so it is code-adjacent. Precise
// refusal/warning split, on platforms that expose POSIX
// ownership/modes: a config file (current or legacy) is REFUSED
// when it or its directory is a symlink, is owned by a user other
// than the current user (or root, for read-only system locations),
// or is world-writable. Group-writable alone is a doctor WARNING,
// not a refusal: default umasks (0002/0007) create group-writable
// files in the user's own group, so refusing it would break every
// hand-written config while adding little against other local
// users, who are stopped by the world-writable/owner checks. On
// Windows POSIX uid/mode bits say nothing about ACLs, so only
// symlink refusal is enforced there and doctor warns that ACLs are
// not verified. Verification covers the file and its immediate
// directory only; ancestors above that directory are the owner's
// responsibility. Refusal is a fixed code: paths and values are
// never echoed.
const flag = (stat, key) => typeof stat[key] === "function" ? stat[key]() : Boolean(stat[key])
function normalized(stat) {
  if (!stat) return null
  return {
    isFile: flag(stat, "isFile"), isDirectory: flag(stat, "isDirectory"),
    isSymbolicLink: flag(stat, "isSymbolicLink"),
    uid: typeof stat.uid === "number" ? stat.uid : null,
    mode: typeof stat.mode === "number" ? stat.mode : null,
    dev: stat.dev ?? null, ino: stat.ino ?? null,
    nlink: typeof stat.nlink === "number" ? stat.nlink : null
  }
}
export function localFileTrustIssues({
  platform = process.platform,
  uid = typeof process.getuid === "function" ? process.getuid() : null,
  file = null, dir = null
} = {}) {
  const issues = []
  const fileStat = normalized(file), dirStat = normalized(dir)
  if (fileStat?.isSymbolicLink) issues.push("file-symlink")
  if (dirStat?.isSymbolicLink) issues.push("dir-symlink")
  if (platform === "win32") return issues
  const foreign = (stat) => stat && uid !== null && stat.uid !== null
    && stat.uid !== uid && stat.uid !== 0
  if (foreign(fileStat)) issues.push("file-owner")
  if (foreign(dirStat)) issues.push("dir-owner")
  if (fileStat?.mode != null && (fileStat.mode & 0o020) !== 0) issues.push("file-group-writable")
  if (dirStat?.mode != null && (dirStat.mode & 0o020) !== 0) issues.push("dir-group-writable")
  if (fileStat?.mode != null && (fileStat.mode & 0o002) !== 0) issues.push("file-world-writable")
  if (dirStat?.mode != null && (dirStat.mode & 0o002) !== 0) issues.push("dir-world-writable")
  return issues
}
/**
 * A hardlinked file is a symlink by another name: writing through
 * one name writes the file behind every other name. The link count
 * is meaningful on Windows too -- NTFS maintains it and Node/libuv
 * surfaces it as stat.nlink (NumberOfLinks) -- so this check must
 * NOT be gated off on win32. (It was, in the bug monitor, which let
 * a hardlinked events file be appended through on Windows while the
 * existing-browser setup targets already refused hardlinks on every
 * platform.) A runtime that reports nlink <= 1 for a multi-linked
 * file cannot support this check; the bug-monitor regression test
 * asserts the reported count so that failure is named, not silent.
 */
export function isHardlinked(stat) {
  return Boolean(stat) && typeof stat.nlink === "number" && stat.nlink > 1
}

// Windows ACL trust for executablePath. POSIX mode bits say nothing
// about Windows ACLs (chmod 0777 does not grant anyone write access
// there, and a default mode does not prove nobody else can write),
// so the POSIX owner/world-writable checks above return no issues
// on win32 by design. For a binary that will be run as the user
// that silence is not acceptable: the target and both parents (the
// link's and the resolved target's) are inspected through their
// real ACLs. Node exposes no ACL API, so one bounded PowerShell
// probe using .NET GetAccessControl directly (paths via the
// environment, never interpolated into the script) returns owner + access rules as
// SIDs; classification below is pure and fixture-testable on POSIX.
// Allow rules granting write-like rights to anyone other than the
// current user, SYSTEM, Administrators or TrustedInstaller are
// "acl-writable-by-others" (Everyone, Authenticated Users,
// BUILTIN\Users, another local user, a custom group -- all count);
// a foreign owner is "acl-owner". Deny rules grant nothing and are
// ignored (an Allow+Deny pair is flagged, fail-closed).
// Inherit-only ACEs do not apply to the object itself and are
// ignored; they govern children the object does not yet have. If
// the probe cannot run or its output cannot be verified, every
// path is "acl-unverified": callers warn precisely instead of
// claiming trust, and never silently treat it as verified.
const WINDOWS_TRUSTED_SIDS = new Set([
  "S-1-5-18", // SYSTEM
  "S-1-5-32-544", // BUILTIN\Administrators
  "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464" // TrustedInstaller
])
// GenericAll/GenericWrite are write grants in generic form (the
// ACE mask bits GENERIC_ALL/GENERIC_WRITE, icacls (GA)/(GW)): an
// object-specific mapping still lets the holder write the binary,
// so they must never classify clean. CreateFiles/CreateDirectories
// are the WriteData/AppendData aliases some producers emit.
const WINDOWS_WRITE_RIGHTS = new Set([
  "FullControl", "Modify", "Write", "WriteData", "AppendData",
  "CreateFiles", "CreateDirectories",
  "WriteExtendedAttributes", "WriteAttributes", "Delete",
  "DeleteSubdirectoriesAndFiles", "ChangePermissions", "TakeOwnership",
  "GenericAll", "GenericWrite"
])
const SID_SHAPE = /^S-\d+(-\d+)+$/
// Node's realpathSync on Windows returns extended-length paths
// (\\?\C:\... or \\?\UNC\server\share\...). The ACL probe
// and icacls reject that prefix, so every resolved target/parent
// probed with it came back as a per-path error and classified
// acl-unverified even on a clean ACL (PR #108 windows unit: a
// trusted temp executable warned, while the un-prefixed link
// parent in the same probe proved writable-by-others fine).
// Strip the prefix before probing; the plain form names the same
// object for ACL purposes.
export function normalizeWindowsAclPath(path) {
  if (typeof path !== "string") return path
  if (/^\\\\\?\\UNC\\/i.test(path)) return `\\\\${path.slice(8)}`
  if (/^\\\\\?\\[A-Za-z]:[\\/]/.test(path)) return path.slice(4)
  return path
}
// ACL-probe JSON shapes vary by PowerShell version and by how the
// entry was produced (the probe below, a fixture, an icacls
// fallback): Access may be a single object instead of an array,
// AccessControlType may serialize as 0/1 instead of Allow/Deny,
// IdentityReference may be an object carrying Value, rights may be
// a bare number, and PropagationFlags may be numeric (InheritOnly
// is bit 2). Normalize every shape to one form before classifying
// so a serialization difference can never silently downgrade a
// verified ACL to acl-unverified -- or upgrade an unverified one.
export function normalizeWindowsAclRule(rule) {
  if (!rule || typeof rule !== "object") return null
  const rawSid = rule.sid ?? rule.IdentityReference?.Value
    ?? rule.IdentityReference ?? rule.identity ?? null
  const rawType = rule.type ?? rule.AccessControlType ?? null
  const type = rawType === 0 || rawType === "0" ? "Allow"
    : rawType === 1 || rawType === "1" ? "Deny"
    : typeof rawType === "string" ? rawType : null
  const rawRights = rule.rights ?? rule.FileSystemRights ?? ""
  const rawPropagation = rule.propagation ?? rule.PropagationFlags ?? ""
  const propagation = typeof rawPropagation === "number"
    ? ((rawPropagation & 2) !== 0 ? "InheritOnly" : "None")
    : String(rawPropagation || "")
  return {
    sid: typeof rawSid === "string" ? rawSid : null,
    type, rights: String(rawRights ?? ""), propagation
  }
}
const WINDOWS_KNOWN_RIGHTS = new Set([
  ...WINDOWS_WRITE_RIGHTS,
  "None", "Read", "ReadAndExecute", "ExecuteFile", "Traverse",
  "ListDirectory", "ReadData", "ReadExtendedAttributes",
  "ReadAttributes", "ReadPermissions", "Synchronize",
  "GenericRead", "GenericExecute"
])
export function classifyWindowsAcl({ ownerSid = null, currentUserSid = null,
  rules } = {}) {
  // ConvertTo-Json can serialize an empty rules array as null
  // (PowerShell version/shape dependent); with a valid owner and
  // current-user SID that explicit null is an ACL granting nobody
  // write access, i.e. clean, not unverified. A scalar rule object
  // is the one-rule shape. A MISSING rules field (undefined) is
  // different evidence entirely (cycle 60 H59-10): the probe never
  // reported the rules, so trust is unverified, never clean. Any
  // other non-array shape stays unverified.
  const ruleList = Array.isArray(rules) ? rules
    : rules === null ? []
    : rules && typeof rules === "object" ? [rules] : null
  if (!SID_SHAPE.test(currentUserSid || "") || ruleList === null)
    return ["acl-unverified"]
  const trusted = (sid) => sid === currentUserSid
    || WINDOWS_TRUSTED_SIDS.has(sid)
  const issues = new Set()
  // An owner that cannot be read as a SID is unverified, but it
  // must not mask a proven writable-by-others grant (the icacls
  // fallback knows grants, not the owner): report both.
  if (!SID_SHAPE.test(ownerSid || "")) issues.add("acl-unverified")
  else if (!trusted(ownerSid)) issues.add("acl-owner")
  for (const rawRule of ruleList) {
    const rule = normalizeWindowsAclRule(rawRule)
    // A rule that cannot be read as an exact Allow/Deny with known
    // rights/propagation tokens is unverified evidence, never a
    // silently skipped (possibly write-granting) ACE.
    if (!rule || (rule.type !== "Allow" && rule.type !== "Deny")) {
      issues.add("acl-unverified"); continue
    }
    const propagationTokens = rule.propagation.split(",")
      .map((token) => token.trim()).filter(Boolean)
    if (propagationTokens.some((token) =>
      !["None", "InheritOnly", "NoPropagateInherit"].includes(token))) {
      issues.add("acl-unverified"); continue
    }
    const rights = rule.rights.split(",")
      .map((right) => right.trim()).filter(Boolean)
    if (!rights.length || rights.some((right) =>
      !/^\d+$/.test(right) && !WINDOWS_KNOWN_RIGHTS.has(right))) {
      issues.add("acl-unverified"); continue
    }
    if (rule.type !== "Allow") continue
    if (rule.propagation.includes("InheritOnly")) continue
    // FileSystemRights.ToString() yields a bare number when the ACE
    // mask is not an exact named combination; decode the write bits
    // instead of treating a numeric mask as read-only.
    const numeric = /^\d+$/.test(rights[0] || "")
      ? Number(rights[0]) : null
    // Specific write bits plus GENERIC_ALL (0x10000000) and
    // GENERIC_WRITE (0x40000000): a mask carrying only generic
    // bits is still a write grant. MAXIMUM_ALLOWED (0x02000000)
    // can expand to any right, so it is write-class too (H78-9).
    // GENERIC_READ/GENERIC_EXECUTE (0x80000000/0x20000000) grant
    // no write and stay clean.
    const writeMask = 2 | 4 | 16 | 64 | 256 | 65536 | 262144 | 524288
      | 0x10000000 | 0x40000000 | 0x02000000
    if (numeric === null
      ? !rights.some((right) => WINDOWS_WRITE_RIGHTS.has(right))
      : (numeric & writeMask) === 0) continue
    if (!SID_SHAPE.test(rule.sid || "")) { issues.add("acl-unverified"); continue }
    if (!trusted(rule.sid)) issues.add("acl-writable-by-others")
  }
  return [...issues]
}
// The probe script asks .NET for SIDs directly
// (GetOwner/GetAccessRules with SecurityIdentifier) instead of
// reading account names and Translate()-ing them back: name
// translation is the fragile step on a CI runner (unresolvable or
// domain-less identities throw, leaving a name where classification
// requires a SID, so a clean ACL reported acl-unverified and an
// Everyone-write grant was masked the same way). SID-native output
// also makes the JSON locale-independent. The script travels as
// -EncodedCommand (base64 UTF-16LE), so no spawn argument quoting
// on Windows can mangle its $, pipes or quotes, and paths still
// arrive via the environment, never interpolated. Output encoding
// is pinned to UTF-8 and the JSON is single-line (-Compress).
export const WINDOWS_ACL_SCRIPT = [
  // Setting OutputEncoding can throw when stdout is redirected
  // with no console handle; that must never kill the probe.
  "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}",
  "$ErrorActionPreference = 'Stop'",
  // Assignment-first parse, never @(... | ConvertFrom-Json):
  // Windows PowerShell 5.1 returns a top-level JSON array as one
  // Object[], so @() around the pipeline nests it -- foreach then
  // iterates once with the whole array, entry.path is an array,
  // no entry matches a wanted path, and every ACL classified
  // acl-unverified (the PR #108 windows-unit root cause, present
  // since the probe was written). Assigning first, then @() on
  // the variable, flattens identically on 5.1 and PowerShell 7.
  "$parsed = $env:MAXROUTER_ACL_PATHS | ConvertFrom-Json",
  "$paths = @($parsed)",
  "$sidType = [System.Security.Principal.SecurityIdentifier]",
  "$me = [string][System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  // Last-resort name -> SID translation, used only when the
  // SID-native .NET calls below throw on a given host (the CI
  // evidence after the ConvertFrom-Json fix was still zero
  // matched entries, i.e. every per-path entry errored). A name
  // that cannot be translated is emitted as-is; classification
  // then reports acl-unverified for it, never trust.
  "function ConvertTo-SidString($value) {",
  "  $text = [string]$value",
  "  if ($text -match '^S-\\d+(-\\d+)+$') { return $text }",
  "  try { return [string](New-Object System.Security.Principal.NTAccount($text)).Translate($sidType).Value } catch { return $text }",
  "}",
  "$ntType = [System.Security.Principal.NTAccount]",
  "$out = @()",
  "foreach ($p in $paths) {",
  // Stage label kept as 'get-acl' so probe summaries stay
  // comparable across probe implementations.
  "  $stage = 'get-acl'",
  "  try {",
  // .NET directly, never the Get-Acl cmdlet: CI evidence on
  // windows-latest was psErrorStages {get-acl:2} with
  // CommandNotFoundException -- the spawned powershell.exe had
  // no Microsoft.PowerShell.Security cmdlet available, so every
  // entry errored before owner/rules. File/Directory
  // GetAccessControl needs no module and returns the same
  // FileSecurity/DirectorySecurity object. A missing path falls
  // to the File call and throws into the per-entry error shape.
  "    $target = [string]$p",
  "    if ([System.IO.Directory]::Exists($target)) { $acl = [System.IO.Directory]::GetAccessControl($target) } else { $acl = [System.IO.File]::GetAccessControl($target) }",
  "    $stage = 'owner'",
  "    try { $owner = [string]$acl.GetOwner($sidType).Value }",
  "    catch { $owner = ConvertTo-SidString $acl.GetOwner($ntType).Value }",
  "    $stage = 'rules'",
  "    $rules = @()",
  "    try {",
  "      foreach ($r in $acl.GetAccessRules($true, $true, $sidType)) {",
  "        $rules += [pscustomobject]@{ sid = [string]$r.IdentityReference.Value; type = [string]$r.AccessControlType; rights = [string]$r.FileSystemRights; propagation = [string]$r.PropagationFlags }",
  "      }",
  "    } catch {",
  "      $rules = @()",
  "      foreach ($r in $acl.GetAccessRules($true, $true, $ntType)) {",
  "        $rules += [pscustomobject]@{ sid = ConvertTo-SidString $r.IdentityReference.Value; type = [string]$r.AccessControlType; rights = [string]$r.FileSystemRights; propagation = [string]$r.PropagationFlags }",
  "      }",
  "    }",
  "    $out += [pscustomobject]@{ path = [string]$p; me = $me; owner = [string]$owner; rules = @($rules) }",
  // Per-entry error stage + exception type name only (never the
  // message, which can echo the path): the summary can then name
  // exactly which stage fails on a runner instead of guessing.
  "  } catch { $out += [pscustomobject]@{ path = [string]$p; error = $true; errorStage = $stage; errorKind = [string]$_.Exception.GetType().Name } }",
  "}",
  "ConvertTo-Json -InputObject @($out) -Depth 6 -Compress"
].join("\n")
export function windowsAclEncodedCommand(script = WINDOWS_ACL_SCRIPT) {
  return Buffer.from(script, "utf16le").toString("base64")
}
// Absolute SystemRoot paths ONLY, never a bare "powershell.exe"/
// "icacls.exe" name: bare-name spawn resolution searches PATH and
// (on Windows) the current directory, so a planted binary in a
// project checkout the host was launched in, or in a writable PATH
// entry, would be executed as the user by a security probe. The
// root itself must be a fully qualified LOCAL drive path: relative
// and drive-relative values resolve against the cwd, a UNC root is
// a network share that can serve a planted binary, and traversal
// segments can walk out of the Windows directory. Anything else
// yields no candidates and the probe fails closed (acl-unverified,
// failure kind no-trusted-system-binary) instead of spawning a
// hijackable name. windir is the fallback only when SystemRoot is
// absent or unusable.
function trustedWindowsSystemRoot(value) {
  if (typeof value !== "string") return null
  const root = value.replace(/[\\/]+$/, "")
  if (!/^[A-Za-z]:[\\/]/.test(root)
    || /[\u0000-\u001f\u007f"<>|?*]/.test(root)
    || root.slice(2).includes(":")) return null
  const segments = root.slice(3).split(/[\\/]+/)
  if (!segments.some((segment) => segment)
    || segments.some((segment) => segment === "." || segment === ".."))
    return null
  return root
}
export function windowsAclProbeCandidates(env = process.env) {
  const root = trustedWindowsSystemRoot(env?.SystemRoot)
    ?? trustedWindowsSystemRoot(env?.windir)
  if (!root) return []
  return [
    `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    `${root}\\System32\\icacls.exe`]
}
// PowerShell may precede the JSON with a BOM or host noise on some
// runners; the payload is the first JSON value in stdout. Anything
// else is a failed probe, never a guessed classification.
export function parseWindowsAclProbeOutput(stdout) {
  const text = String(stdout || "").replace(/^\uFEFF/, "")
  const start = Math.min(...["[", "{"].map((mark) => {
    const at = text.indexOf(mark)
    return at === -1 ? Infinity : at
  }))
  if (!Number.isFinite(start)) throw new Error("windows acl probe failed")
  const parsed = JSON.parse(text.slice(start).trim())
  return Array.isArray(parsed) ? parsed : [parsed]
}
// icacls fallback, used only when every PowerShell candidate
// fails or matches nothing. icacls prints grants, not the owner,
// so its entries can prove writable-by-others but can never prove
// a clean ACL: owner stays null and classification keeps
// acl-unverified alongside any proven grant. icacls prints
// resolvable identities by NAME (a grant made as *S-1-1-0 displays
// as Everyone), so the well-known names below map to their SIDs --
// without that map the fallback could never prove the broad grant
// it exists to prove. Unknown names stay names and classify
// unverified, never trusted. Real icacls output puts simple
// rights OUTSIDE the parentheses (Everyone:(OI)(CI)W,
// BUILTIN\Users:(OI)(CI)RX) and special rights inside
// ((OI)(CI)(W,DC)); both shapes parse. Rights letters: F full,
// M modify, W write, D delete, GA generic-all, GW generic-write
// (generic grants are write grants, never clean); (IO)
// inherit-only, (DENY) is a deny ACE. Read/execute letters
// (R, X, RX, RD, GR, GE...) grant no write and are dropped here
// so they cannot mask anything. WDAC (write DAC / change
// permissions) and WO (write owner / take ownership) grant no
// write-data right, but either one lets the holder rewrite the
// ACL or take the object over and then grant themselves full
// control, so a broad WDAC/WO grant is takeover-able and must
// classify writable-by-others exactly like the PowerShell path
// (ChangePermissions/TakeOwnership in WINDOWS_WRITE_RIGHTS);
// dropping them here let the icacls fallback prove a clean ACL
// over a takeover grant (H78-9). MA (maximum allowed) can expand
// to any right at access-check time, so it is write-class too.
// Any rights token outside the closed icacls vocabulary below is
// unproven evidence, never a silently dropped (possibly
// takeover-granting) ACE: it fails closed as a write rule, the
// same stance classifyWindowsAcl takes for unknown rights names.
const ICACLS_WRITE = /^(F|M|W|D|WD|AD|WEA|WA|DC|DE|GA|GW|WDAC|WO|MA)$/
const ICACLS_KNOWN_NON_WRITE = /^(N|R|RX|RD|RA|REA|RC|X|S|GR|GE|AS)$/
const ICACLS_WELL_KNOWN = new Map([
  ["everyone", "S-1-1-0"],
  ["nt authority\\authenticated users", "S-1-5-11"],
  ["authenticated users", "S-1-5-11"],
  ["builtin\\users", "S-1-5-32-545"],
  ["nt authority\\system", "S-1-5-18"],
  ["builtin\\administrators", "S-1-5-32-544"]
])
export function parseIcaclsAcl(stdout, path) {
  const rules = []
  for (const rawLine of String(stdout || "").split(/\r?\n/)) {
    // The first line prefixes the exact probed path; strip it
    // verbatim so paths with spaces cannot leave residue in the
    // identity. Later lines are indented identity lines.
    const line = path && rawLine.startsWith(path)
      ? rawLine.slice(path.length).trim() : rawLine.trim()
    const match = line.match(/^(.*?):((?:\([^)]*\))*)([A-Za-z,]*)\s*$/)
    if (!match || (!match[2] && !match[3])) continue
    // Fallback when icacls echoes the path in another form: drop
    // leading path tokens (they carry the drive colon); identities
    // with spaces ("NT AUTHORITY\SYSTEM") survive.
    const identity = match[1].trim().split(/\s+/)
      .filter((token) => !token.includes(":"))
      .join(" ").replace(/^\*/, "")
    if (!identity) continue
    const groups = [...match[2].matchAll(/\(([^)]*)\)/g)]
      .map((group) => group[1])
    const rights = groups.filter((group) =>
      !/^(OI|CI|IO|NP|I|DENY)$/i.test(group))
    if (match[3]) rights.push(match[3])
    const tokens = rights.flatMap((right) =>
      right.split(",").map((letter) => letter.trim()).filter(Boolean))
    const write = tokens.some((token) => ICACLS_WRITE.test(token)
      || !ICACLS_KNOWN_NON_WRITE.test(token))
    if (!write) continue
    rules.push({
      sid: ICACLS_WELL_KNOWN.get(identity.toLowerCase()) || identity,
      type: groups.some((group) => /^DENY$/i.test(group))
        ? "Deny" : "Allow",
      rights: "Write",
      propagation: groups.some((group) => /^IO$/i.test(group))
        ? "InheritOnly" : "None"
    })
  }
  return { path, me: null, owner: null, rules, partial: true }
}
// Failure kinds are classified for doctor/tests without ever
// echoing a path, stderr text or the script:
// no-trusted-system-binary (no fully qualified local
// SystemRoot/windir, so nothing was spawned), spawn-enoent,
// spawn-error, timeout, exit-nonzero, empty-stdout, parse-error,
// no-matched-entries, icacls-failed. The last kind is retained
// in-process only.
let lastWindowsAclProbeFailure = null
export function windowsAclProbeFailure() {
  return lastWindowsAclProbeFailure
}
// Entry-shape summary of the last probe, for tests/diagnostics
// only: counts and SID-shape booleans, never paths, SIDs or stderr.
// It separates the failure branches one CI log line at a time --
// probe threw vs entries returned but errored/unmatched vs entries
// matched but me/owner/rules shapes classify unverified -- instead
// of guessing which stage produced acl-unverified.
let lastWindowsAclProbeSummary = null
export function windowsAclProbeSummary() {
  return lastWindowsAclProbeSummary
}
// PowerShell-stage summary retained across the icacls fallback:
// without it the fallback entries overwrote the summary and CI
// could not distinguish per-path PowerShell error entries (with
// stage/kind) from entries whose path simply did not match.
let lastPowerShellProbeSummary = null
function summarizePowerShellEntries(entries, wanted) {
  const counts = (values) => {
    const out = {}
    for (const value of values) {
      const key = /^[A-Za-z0-9_.-]{1,64}$/.test(value || "")
        ? value : "unknown"
      out[key] = (out[key] || 0) + 1
    }
    return out
  }
  const errored = entries.filter((entry) => entry?.error)
  return {
    psEntries: entries.length,
    psErrorEntries: errored.length,
    psMatched: entries.filter((entry) =>
      entry && !entry.error && wanted.has(entry.path)).length,
    psUnmatchedEntries: entries.filter((entry) =>
      entry && !entry.error && !wanted.has(entry.path)).length,
    psErrorStages: counts(errored.map((entry) => entry.errorStage)),
    psErrorKinds: counts(errored.map((entry) => entry.errorKind))
  }
}
function probeFailureKind(result) {
  if (result?.error?.code === "ENOENT") return "spawn-enoent"
  if (result?.error?.code === "ETIMEDOUT"
    || result?.signal === "SIGTERM") return "timeout"
  if (result?.error) return "spawn-error"
  if (result?.status !== 0) return "exit-nonzero"
  if (!result?.stdout?.trim()) return "empty-stdout"
  return "parse-error"
}
export function runWindowsAclProbe(paths, {
  env = process.env, spawnImpl = spawnSync
} = {}) {
  // 30s, not 10s: a cold powershell.exe plus the ACL probe under parallel
  // test/CI load regularly exceeds 10s, and a killed probe reports
  // every path acl-unverified -- honest, but it made a trusted
  // executable warn and a writable-by-Everyone parent look merely
  // unverified on windows-latest. The result is cached (below), so
  // the bound is paid at most once per TTL, not per site. stdin is
  // closed (input: "") so the child can never wait on the host's
  // pipe, and stderr is captured only to classify the failure
  // kind, never surfaced.
  lastPowerShellProbeSummary = null
  const candidates = windowsAclProbeCandidates(env)
  if (!candidates.length) {
    // Fail closed WITHOUT spawning: the only alternatives are
    // bare names resolved via PATH/current directory, which a
    // planted binary can hijack. Exact why/where/next step, no
    // env value echoed; callers report acl-unverified.
    lastWindowsAclProbeFailure = "no-trusted-system-binary"
    const error = new Error("windows acl probe failed"
      + " (innerStage acl-probe-resolve-system-binary): no fully"
      + " qualified local SystemRoot/windir is set, so no trusted"
      + " absolute powershell.exe/icacls.exe path can be formed and"
      + " bare PATH/current-directory names are refused because a"
      + " planted binary could be spawned instead; next step: set"
      + " SystemRoot to the local Windows directory and rerun"
      + " doctor; until then ACLs stay acl-unverified")
    error.innerStage = "acl-probe-resolve-system-binary"
    error.failureKind = "no-trusted-system-binary"
    throw error
  }
  const powershell = candidates.filter((candidate) =>
    /powershell\.exe$/i.test(candidate))
  let failure = "spawn-enoent"
  for (const exe of powershell) {
    const result = spawnImpl(exe,
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-EncodedCommand", windowsAclEncodedCommand()], {
        env: { ...env, MAXROUTER_ACL_PATHS: JSON.stringify(paths) },
        // cwd pinned to the binary's own system directory so the
        // host's working directory is never consulted for the
        // executable or its DLLs.
        cwd: win32.dirname(exe),
        encoding: "utf8", timeout: 30_000, windowsHide: true,
        input: "", maxBuffer: 1024 * 1024
      })
    if (!result.error && result.status === 0 && result.stdout?.trim()) {
      try {
        const entries = parseWindowsAclProbeOutput(result.stdout)
        // Zero entries matching a wanted path is a probe failure,
        // not a verdict: it is exactly the shape the nested-array
        // ConvertFrom-Json bug produced (entry.path an array), and
        // accepting it silently disabled the icacls fallback while
        // every path reported acl-unverified. Fall through to
        // icacls with the failure kind named.
        const wanted = new Set(paths)
        lastPowerShellProbeSummary =
          summarizePowerShellEntries(entries, wanted)
        const matched = lastPowerShellProbeSummary.psMatched
        if (matched > 0) {
          lastWindowsAclProbeFailure = null
          return entries
        }
        failure = "no-matched-entries"
        break
      } catch { failure = "parse-error"; continue }
    }
    failure = probeFailureKind(result)
    // A missing binary is the only failure another candidate can
    // fix; a timeout or nonzero exit would just repeat slower.
    if (failure !== "spawn-enoent") break
  }
  // PowerShell unavailable: icacls can still prove a broad
  // writable-by-others grant. It cannot prove trust (no owner,
  // no current-user SID), so entries stay partial/unverified.
  const icacls = candidates.filter((candidate) =>
    /icacls\.exe$/i.test(candidate))
  for (const exe of icacls) {
    const entries = []
    let ok = true
    for (const path of paths) {
      const result = spawnImpl(exe, [path], {
        env, cwd: win32.dirname(exe), encoding: "utf8", timeout: 10_000,
        windowsHide: true, input: "", maxBuffer: 256 * 1024
      })
      if (result.error || result.status !== 0
        || !result.stdout?.trim()) { ok = false; break }
      entries.push(parseIcaclsAcl(result.stdout, path))
    }
    if (ok) {
      lastWindowsAclProbeFailure = failure
      return entries
    }
  }
  lastWindowsAclProbeFailure = failure
  throw new Error("windows acl probe failed")
}
// Doctor checks every site in one process and optionsForSite runs
// per connect; cache the default probe briefly so one executable
// does not spawn PowerShell per site. An ACL changed inside the TTL
// is picked up on the next probe after it expires.
const windowsAclCache = new Map()
const WINDOWS_ACL_CACHE_MS = 30_000
export function windowsAclIssues(paths, {
  platform = process.platform, runImpl = null, now = Date.now()
} = {}) {
  const wanted = [...new Set(paths.filter((path) =>
    typeof path === "string" && path).map(normalizeWindowsAclPath))]
  const issues = new Map(wanted.map((path) => [path, ["acl-unverified"]]))
  if (platform !== "win32")
    return new Map(wanted.map((path) => [path, []]))
  if (!wanted.length) return issues
  const cacheKey = JSON.stringify(wanted)
  if (!runImpl) {
    const cached = windowsAclCache.get(cacheKey)
    if (cached && now - cached.at < WINDOWS_ACL_CACHE_MS)
      return new Map(cached.issues)
  }
  // Summary state is per probe call: clear the PowerShell-stage
  // summary before running so an injected runImpl (or a probe that
  // never reaches PowerShell) cannot inherit stale ps* fields from
  // an earlier real probe in the same process. runWindowsAclProbe
  // repopulates it when its PowerShell stage actually runs.
  lastPowerShellProbeSummary = null
  let entries
  try { entries = (runImpl || runWindowsAclProbe)(wanted) }
  catch {
    lastWindowsAclProbeSummary = { wanted: wanted.length, threw: true,
      ...(lastPowerShellProbeSummary || {}) }
    // Cache the unverified verdict for the same TTL: without this,
    // doctor re-spawns the slow probe per site and each spawn makes
    // the next timeout more likely. It still warns, never trusts.
    if (!runImpl) windowsAclCache.set(cacheKey,
      { at: now, issues: new Map(issues) })
    return issues
  }
  if (!Array.isArray(entries)) {
    lastWindowsAclProbeSummary = { wanted: wanted.length,
      entriesNotArray: true }
    return issues
  }
  lastWindowsAclProbeSummary = {
    wanted: wanted.length,
    entries: entries.length,
    errorEntries: entries.filter((entry) => entry?.error).length,
    matched: entries.filter((entry) =>
      entry && !entry.error && issues.has(entry.path)).length,
    partial: entries.filter((entry) => entry?.partial).length,
    meSidShape: entries.some((entry) =>
      SID_SHAPE.test(entry?.me || "")),
    ownerSidShape: entries.some((entry) =>
      SID_SHAPE.test(entry?.owner || "")),
    rules: entries.reduce((count, entry) => count
      + (Array.isArray(entry?.rules) ? entry.rules.length : 0), 0),
    ruleSidShapes: entries.reduce((count, entry) => count
      + (Array.isArray(entry?.rules)
        ? entry.rules.filter((rule) =>
          SID_SHAPE.test(normalizeWindowsAclRule(rule)?.sid || "")).length
        : 0), 0),
    ...(lastPowerShellProbeSummary || {})
  }
  if (lastWindowsAclProbeSummary.matched === 0)
    lastWindowsAclProbeFailure = "no-matched-entries"
  else if (lastWindowsAclProbeSummary.partial === 0)
    lastWindowsAclProbeFailure = null
  // Duplicate entries for one path (cycle 60 H59-10) never let a
  // later clean entry overwrite an earlier proven grant (or an
  // error entry): issues union across every entry for the path and
  // the duplication itself is acl-unverified, named in the summary.
  // A missing rules field stays missing (undefined -> unverified);
  // only an explicit null is the PowerShell empty-rules shape.
  const seenPaths = new Set()
  let duplicateEntries = 0, missingRulesEntries = 0
  for (const entry of entries) {
    if (!entry || !issues.has(entry.path)) continue
    const duplicate = seenPaths.has(entry.path)
    if (duplicate) duplicateEntries++
    seenPaths.add(entry.path)
    if (entry.error) {
      if (duplicate) {
        const prior = issues.get(entry.path)
        if (!prior.includes("acl-unverified"))
          issues.set(entry.path, [...prior, "acl-unverified"])
      }
      continue
    }
    if (!("rules" in entry)) missingRulesEntries++
    const classified = classifyWindowsAcl({
      ownerSid: entry.owner, currentUserSid: entry.me,
      rules: entry.rules
    })
    if (entry.partial) {
      // icacls fallback: no owner/current-user SID, so trust can
      // never be claimed -- but a broad-principal write grant is
      // proven regardless of who the current user is.
      const broad = new Set(["S-1-1-0", "S-1-5-11", "S-1-5-32-545"])
      const rules = Array.isArray(entry.rules) ? entry.rules : []
      const proven = rules.some((raw) => {
        const rule = normalizeWindowsAclRule(raw)
        return rule?.type === "Allow" && broad.has(rule.sid)
          && !rule.propagation.includes("InheritOnly")
      })
      if (proven && !classified.includes("acl-writable-by-others"))
        classified.push("acl-writable-by-others")
      if (!classified.includes("acl-unverified"))
        classified.push("acl-unverified")
    }
    if (duplicate) {
      const merged = [...new Set([...issues.get(entry.path), ...classified])]
      if (!merged.includes("acl-unverified")) merged.push("acl-unverified")
      issues.set(entry.path, merged)
    } else {
      issues.set(entry.path, classified)
    }
  }
  if (duplicateEntries)
    lastWindowsAclProbeSummary.duplicateEntries = duplicateEntries
  if (missingRulesEntries)
    lastWindowsAclProbeSummary.missingRulesEntries = missingRulesEntries
  if (!runImpl) windowsAclCache.set(cacheKey,
    { at: now, issues: new Map(issues) })
  return issues
}

/** Group-writable warns; every other trust issue refuses the read. */
export function trustIssueRefuses(issue) {
  return !issue.endsWith("-group-writable")
}
/** Stat-only trust inspection for doctor; reads no file content. */
export function inspectLocalFileTrust(file, options = {}) {
  let fileStat
  try { fileStat = lstatSync(file) }
  catch (error) {
    if (error.code === "ENOENT") return { exists: false, issues: [], file: null, dir: null }
    return { exists: true, issues: ["file-unreadable"], file: null, dir: null }
  }
  let dirStat = null
  try { dirStat = lstatSync(dirname(file)) } catch { /* reported below */ }
  const issues = localFileTrustIssues({ ...options, file: fileStat, dir: dirStat })
  if (!dirStat) issues.push("dir-unreadable")
  return { exists: true, issues, file: normalized(fileStat), dir: normalized(dirStat) }
}

export function readBoundedLocalText(file, maxBytes, { unreadable, tooLarge, untrusted, noFollow }) {
  // Callers that pass `untrusted` get fail-closed trust verification
  // (browser.json, connections.json, accounts.json); other local
  // files keep the plain bounded read. `noFollow` alone refuses
  // symlinks without mode/owner checks
  // (doctor's presence scan of a file it will not honor).
  let before = null
  if (untrusted || noFollow) {
    const inspection = inspectLocalFileTrust(file)
    if (!inspection.exists) return null
    before = inspection.file
    const refusal = untrusted || unreadable
    if (inspection.issues.some((issue) => issue.endsWith("-symlink"))) throw new Error(refusal)
    if (untrusted && inspection.issues.some(trustIssueRefuses)) throw new Error(untrusted)
    if (!before?.isFile) throw new Error(unreadable)
    if (inspection.dir && !inspection.dir.isDirectory) throw new Error(refusal)
  }
  let descriptor
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK || 0)
      | ((untrusted || noFollow) ? (constants.O_NOFOLLOW || 0) : 0))
  } catch (error) {
    if (error.code === "ENOENT" && !before) return null
    // A swap to a symlink between lstat and open lands here (ELOOP)
    // where O_NOFOLLOW exists; it is a trust refusal, not a read error.
    if ((untrusted || noFollow) && (error.code === "ELOOP" || error.code === "ENOENT"))
      throw new Error(untrusted || unreadable)
    throw new Error(unreadable)
  }
  try {
    const metadata = fstatSync(descriptor)
    if (!metadata.isFile()) throw new Error(unreadable)
    if (untrusted) {
      // Re-verify the opened inode, not just the path checked before:
      // a swapped file must still be owner-trusted and not writable
      // by others, and must be the inode that was inspected.
      const opened = normalized(metadata)
      if (before && (opened.dev !== before.dev || opened.ino !== before.ino))
        throw new Error(untrusted)
      if (localFileTrustIssues({ file: metadata }).some(trustIssueRefuses)) throw new Error(untrusted)
    }
    if (metadata.size > maxBytes) throw new Error(tooLarge)
    const buffer = Buffer.alloc(maxBytes + 1)
    let bytes = 0
    while (bytes < buffer.length) {
      const count = readSync(descriptor, buffer, bytes, buffer.length - bytes, null)
      if (!count) break
      bytes += count
    }
    // Reading one extra byte also detects growth after the metadata check.
    if (bytes > maxBytes) throw new Error(tooLarge)
    return buffer.toString("utf8", 0, bytes)
  } catch (error) {
    throw new Error(error.message === tooLarge || error.message === untrusted
      ? error.message : unreadable)
  } finally { try { closeSync(descriptor) } catch {} }
}
