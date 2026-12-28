// Chromium-fixture preflight for the browser CI job.
//
// The bun Chromium-fixture tests (test/browser/accounts-activation.
// test.mjs) register through a conditional skip when no Playwright
// Chromium executable exists, so unit legs without a browser stay
// green. In the browser CI job Chromium is installed on purpose:
// if that install silently produced no usable browser, the fixture
// tests would skip and the job would still go green, proving
// nothing. The browser job therefore sets MAXROUTER_REQUIRE_CHROMIUM=1
// and runs this preflight before the shards: the exact executable
// the fixture tests probe must exist and must actually launch.
//
// Without the env flag this is a no-op success, so local runs on a
// machine with no browser are unaffected.

import { existsSync } from "node:fs"
import { pathToFileURL } from "node:url"

export async function checkChromiumFixture({
  env = process.env,
  loadChromium = async () => (await import("playwright-core")).chromium,
  exists = existsSync,
} = {}) {
  if (env.MAXROUTER_REQUIRE_CHROMIUM !== "1")
    return { required: false, ok: true,
      detail: "MAXROUTER_REQUIRE_CHROMIUM is not 1; Chromium fixture preflight not required" }
  let executablePath
  try {
    const chromium = await loadChromium()
    executablePath = chromium.executablePath()
    if (!executablePath || !exists(executablePath))
      return { required: true, ok: false,
        detail: `why=playwright Chromium executable is missing where=scripts/require-chromium.mjs executablePath=${executablePath || "none"} next=run the browser job install step (npx playwright-core install --with-deps chromium) and check its output; fixture tests must not skip in this job` }
    const browser = await chromium.launch({ headless: true })
    await browser.close()
  } catch (error) {
    const message = String(error?.message || error).split("\n")[0].slice(0, 200)
    return { required: true, ok: false,
      detail: `why=playwright Chromium did not launch where=scripts/require-chromium.mjs executablePath=${executablePath || "unknown"} error=${message} next=fix the browser job install step (npx playwright-core install --with-deps chromium); fixture tests must not skip in this job` }
  }
  return { required: true, ok: true,
    detail: `Chromium fixture preflight passed: ${executablePath} launches headless` }
}

if (process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await checkChromiumFixture()
  if (result.ok) console.log(result.detail)
  else {
    console.error(`::error title=Chromium fixture preflight failed::${result.detail}`)
    process.exitCode = 1
  }
}
