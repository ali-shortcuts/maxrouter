#!/usr/bin/env node
import { randomBytes } from "node:crypto"
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { EXISTING_BROWSER_HOST, existingBrowserPaths, nativeHostManifest } from "../src/browser/existing-browser.mjs"

const args = process.argv.slice(2)
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const extensionId = value("--extension-id")
const browser = value("--browser") || "chrome"
if (!["chrome", "edge"].includes(browser)) throw new Error("--browser must be chrome or edge")
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const paths = existingBrowserPaths()
await mkdir(paths.configDir, { recursive: true, mode: 0o700 })
let token = ""
try { token = (await readFile(paths.tokenFile, "utf8")).trim() } catch {}
if (token.length < 32) {
  token = randomBytes(32).toString("hex")
  await writeFile(paths.tokenFile, `${token}\n`, { mode: 0o600 })
  await chmod(paths.tokenFile, 0o600).catch(() => {})
}
const hostScript = join(root, "bin", "maxrouter-native-host.mjs")
const wrapper = join(paths.configDir, process.platform === "win32" ? "maxrouter-native-host.bat" : "maxrouter-native-host.sh")
const wrapperBody = process.platform === "win32"
  ? `@echo off\r\n"${process.execPath}" "${hostScript}" %*\r\n`
  : `#!/bin/sh\nexec "${process.execPath}" "${hostScript}" "$@"\n`
await writeFile(wrapper, wrapperBody, { mode: 0o700 })
await chmod(wrapper, 0o700).catch(() => {})
const manifest = nativeHostManifest({ extensionId, hostPath: wrapper })
const manifestPath = join(paths.configDir, `${EXISTING_BROWSER_HOST}.json`)
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
if (process.platform === "win32") {
  const key = browser === "edge"
    ? "HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Edge\\NativeMessagingHosts"
    : "HKEY_CURRENT_USER\\SOFTWARE\\Google\\Chrome\\NativeMessagingHosts"
  const regPath = join(paths.configDir, "maxrouter-existing-browser.reg")
  await writeFile(regPath, `Windows Registry Editor Version 5.00\r\n\r\n[${key}\\${EXISTING_BROWSER_HOST}]\r\n@="${manifestPath.replaceAll("\\", "\\\\")}"\r\n`)
  console.log(`Created ${manifestPath}\nCreated ${regPath}\nDouble-click the .reg file once, restart ${browser}, then run: maxrouter existing-browser ping`)
} else {
  const dir = process.platform === "darwin"
    ? join(process.env.HOME, "Library", "Application Support", browser === "edge" ? "Microsoft Edge" : "Google/Chrome", "NativeMessagingHosts")
    : join(process.env.HOME, ".config", browser === "edge" ? "microsoft-edge" : "google-chrome", "NativeMessagingHosts")
  await mkdir(dir, { recursive: true })
  const installed = join(dir, `${EXISTING_BROWSER_HOST}.json`)
  await writeFile(installed, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  console.log(`Installed native host manifest: ${installed}\nRestart ${browser}, then run: maxrouter existing-browser ping`)
}
