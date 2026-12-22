#!/usr/bin/env node
// Thin wrapper over the shared setup used by
// `maxrouter existing-browser setup` (same validation, same writes).
import {
  parseExistingBrowserSetupArgs, setupExistingBrowser
} from "../src/browser/existing-browser-setup.mjs"

const parsed = parseExistingBrowserSetupArgs(process.argv.slice(2))
if (!parsed) {
  console.error("USAGE_ERROR: node scripts/setup-existing-browser.mjs [--extension-id <id>] [--browser chrome|edge]")
  process.exitCode = 1
} else {
  try {
    const result = await setupExistingBrowser(parsed)
    console.log(`Extension ID (pinned): ${result.extensionId}\nInstalled native host manifest: ${result.installedManifest ?? result.manifestPath}\n${result.nextStep}`)
  } catch (error) {
    const code = /^[A-Z][A-Z0-9_]+$/.test(String(error?.message || "").split(":")[0])
      ? String(error.message).split(":")[0] : "EXISTING_BROWSER_FAILED"
    // Identity errors carry their exact next step and no secret;
    // everything else stays code-only.
    console.error(code.startsWith("EXISTING_BROWSER_EXTENSION_ID")
      ? String(error.message)
      : `${code}: existing-browser setup did not finish; no token or credential is shown.`)
    process.exitCode = 1
  }
}
