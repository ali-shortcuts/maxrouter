import { access, stat } from "node:fs/promises"
import { constants } from "node:fs"
import { posix, win32 } from "node:path"

// Installed-browser discovery shared by doctor (presence only) and
// the production launcher (which needs the actual executable to
// start Chrome/Edge directly). Candidate paths are local facts:
// callers must never surface them in errors, logs or diagnostics.
export function browserCandidates(platform = process.platform, env = process.env) {
  const pathApi = platform === "win32" ? win32 : posix
  const pathDirs = String(env?.PATH || "")
    .split(platform === "win32" ? ";" : ":")
    .filter((dir) => dir && pathApi.isAbsolute(dir)).slice(0, 64)
  const onPath = (names) => pathDirs.flatMap((dir) =>
    names.map((name) => pathApi.join(dir, name)))
  let chrome = [], msedge = []
  if (platform === "win32") {
    const roots = [env?.ProgramFiles, env?.ProgramW6432,
      env?.["ProgramFiles(x86)"], env?.LOCALAPPDATA]
      .filter((root) => typeof root === "string" && win32.isAbsolute(root))
    if (!roots.length) roots.push("C:\\Program Files", "C:\\Program Files (x86)")
    chrome = roots.map((root) => win32.join(root, "Google", "Chrome", "Application", "chrome.exe"))
    msedge = roots.map((root) => win32.join(root, "Microsoft", "Edge", "Application", "msedge.exe"))
    chrome.push(...onPath(["chrome.exe"]))
    msedge.push(...onPath(["msedge.exe"]))
  } else if (platform === "darwin") {
    const roots = ["/Applications",
      ...(typeof env?.HOME === "string" && posix.isAbsolute(env.HOME)
        ? [posix.join(env.HOME, "Applications")] : [])]
    chrome = roots.map((root) => posix.join(root, "Google Chrome.app", "Contents", "MacOS", "Google Chrome"))
    msedge = roots.map((root) => posix.join(root, "Microsoft Edge.app", "Contents", "MacOS", "Microsoft Edge"))
    chrome.push(...onPath(["google-chrome", "google-chrome-stable"]))
    msedge.push(...onPath(["microsoft-edge", "microsoft-edge-stable"]))
  } else {
    chrome = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable",
      "/opt/google/chrome/chrome",
      ...onPath(["google-chrome", "google-chrome-stable"])]
    msedge = ["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable",
      "/opt/microsoft/msedge/msedge",
      ...onPath(["microsoft-edge", "microsoft-edge-stable"])]
  }
  return { chrome: [...new Set(chrome)], msedge: [...new Set(msedge)] }
}

export async function executableFile(path, platform = process.platform) {
  try {
    const info = await stat(path)
    if (!info.isFile()) return false
    if (platform !== "win32") {
      // POSIX executability is the execute bit. The mode check is
      // host-independent (a win32 host reports 0o666 for regular
      // files, so a simulated-linux leg still reads correctly
      // there, where access(X_OK) would succeed for any file).
      // The real access(X_OK) probe only runs on a POSIX host,
      // where it also covers ACL/noexec-mount refusals.
      if (!(info.mode & 0o111)) return false
      if (process.platform !== "win32")
        await access(path, constants.X_OK)
    }
    return true
  } catch { return false }
}

/**
 * Resolve the browser binary for one launch. An explicit
 * executablePath wins (trust validation happens in config/options);
 * channel "chromium" means Playwright's bundled Chromium; chrome /
 * msedge resolve to the first installed candidate. Returns null
 * when the requested installed browser is absent — the caller
 * decides whether a fallback is allowed (only the unconfigured
 * Chrome default may fall back to Edge).
 */
export async function resolveBrowserExecutable({
  channel = "chrome", executablePath = null,
  platform = process.platform, env = process.env,
  fileExists = null, bundledExecutablePath = null
} = {}) {
  const check = typeof fileExists === "function"
    ? fileExists : (path) => executableFile(path, platform)
  if (executablePath) {
    return (await check(executablePath)) ? executablePath : null
  }
  if (channel === "chromium") {
    return bundledExecutablePath
      && (await check(bundledExecutablePath)) ? bundledExecutablePath : null
  }
  const candidates = browserCandidates(platform, env)[channel] ?? []
  for (const candidate of candidates) {
    if (await check(candidate)) return candidate
  }
  return null
}
