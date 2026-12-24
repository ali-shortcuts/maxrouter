import { lstat, rm } from "node:fs/promises"
import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { posix, win32 } from "node:path"
import { absoluteEnvPath } from "./local-text.mjs"
import { EXISTING_BROWSER_HOST } from "./existing-browser.mjs"

// One-root uninstall (owner design 2026-12-23): everything MaxRouter
// owns on disk lives under ~/.local/share/maxrouter/ (browser/,
// bug-monitor/, config/ including the native-host manifest, wrapper
// and token). Exactly two things cannot live inside that folder:
//   1. Chrome/Edge's own extension registration (inside the browser
//      profile; only the user can remove the extension in
//      chrome://extensions / edge://extensions), and
//   2. the native-messaging registration the browser requires in its
//      own location: the Windows registry key
//      HKCU\SOFTWARE\<Google\Chrome|Microsoft\Edge>\NativeMessagingHosts\
//      com.maxrouter.browser, or on Linux/macOS the manifest copy in
//      the browser's NativeMessagingHosts folder.
// Uninstall removes the root folder, any legacy/previous folders,
// the manifest copies, and the registry keys; the extension and the
// Magpie/OpenCode plugin registration are named as manual steps.
export function uninstallPlan({
  env = process.env, home = env.HOME || env.USERPROFILE || homedir(),
  platform = process.platform
} = {}) {
  // Separators follow the platform parameter, not the host OS
  // (same rule as existingBrowserPaths).
  const { join } = platform === "win32" ? win32 : posix
  const base = absoluteEnvPath(home, "HOME/USERPROFILE", platform)
  const root = join(base, ".local", "share", "maxrouter")
  const removeDirs = [
    root,
    join(base, ".local", "share", "opencode-multiverse-auth"),
    join(base, ".config", "maxrouter"),
    join(base, ".config", "opencode-multiverse-auth")
  ]
  const manifestFiles = platform === "win32" ? []
    : platform === "darwin" ? [
      join(base, "Library", "Application Support", "Google", "Chrome",
        "NativeMessagingHosts", `${EXISTING_BROWSER_HOST}.json`),
      join(base, "Library", "Application Support", "Microsoft Edge",
        "NativeMessagingHosts", `${EXISTING_BROWSER_HOST}.json`)]
    : [
      join(base, ".config", "google-chrome", "NativeMessagingHosts",
        `${EXISTING_BROWSER_HOST}.json`),
      join(base, ".config", "microsoft-edge", "NativeMessagingHosts",
        `${EXISTING_BROWSER_HOST}.json`)]
  const registryKeys = platform === "win32" ? [
    `HKCU\\SOFTWARE\\Google\\Chrome\\NativeMessagingHosts\\${EXISTING_BROWSER_HOST}`,
    `HKCU\\SOFTWARE\\Microsoft\\Edge\\NativeMessagingHosts\\${EXISTING_BROWSER_HOST}`
  ] : []
  return Object.freeze({
    root, removeDirs, manifestFiles, registryKeys,
    manualSteps: [
      "Remove the MaxRouter extension in chrome://extensions (edge://extensions on Edge): Chrome's own extension registration lives in the browser profile and cannot be deleted from disk by MaxRouter.",
      "Remove the MaxRouter plugin in Magpie/OpenCode (its registration lives in the host's own config), and delete the extracted package/clone folder if you kept one.",
      "Restart Chrome/Edge once so the native-messaging registration is dropped."
    ]
  })
}

const defaultExec = (file, args) => new Promise((resolve) => {
  execFile(file, args, (error) => resolve(error ? 1 : 0))
})

export async function runUninstall({
  confirm = false, env, home, platform = process.platform,
  remove = (path) => rm(path, { recursive: true, force: true }),
  exec = defaultExec
} = {}) {
  const plan = uninstallPlan({ env, home, platform })
  if (!confirm) return { dryRun: true, removed: [], plan }
  const removed = []
  for (const dir of plan.removeDirs) {
    const stat = await lstat(dir).catch(() => null)
    if (!stat) continue
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new Error(`UNINSTALL_UNSAFE: ${dir} is a symlink or not a directory; remove it manually. Nothing was deleted through it.`)
    await remove(dir)
    removed.push(dir)
  }
  for (const file of plan.manifestFiles) {
    const stat = await lstat(file).catch(() => null)
    if (!stat) continue
    if (stat.isSymbolicLink() || !stat.isFile())
      throw new Error(`UNINSTALL_UNSAFE: ${file} is a symlink or not a file; remove it manually.`)
    await remove(file)
    removed.push(file)
  }
  for (const key of plan.registryKeys) {
    // reg.exe delete is idempotent for our purpose: a missing key
    // (browser never set up) is already uninstalled.
    await exec("reg.exe", ["delete", key, "/f"])
    removed.push(key)
  }
  return { dryRun: false, removed, plan }
}
