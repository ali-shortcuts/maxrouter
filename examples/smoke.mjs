// Offline package registration check. Does not launch a browser or connect.
//
// Isolated from real user state: plugin registration reads the account
// registry/config, so point MAXROUTER_CONFIG_DIR at a fresh scratch
// directory BEFORE importing the plugin. Without this the smoke check
// read (and could migrate) the operator's real registry and its output
// depended on which accounts happened to be registered.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const scratch = mkdtempSync(join(tmpdir(), "maxrouter-examples-smoke-"))
process.env.MAXROUTER_CONFIG_DIR = scratch
try {
  const plugins = await import("../opencode.mjs")
  // opencode.mjs carries the eight legacy V1/Magpie provider functions
  // plus 32 predeclared per-account slot functions (slots 2-5). A slot
  // with no enabled account returns empty hooks and registers nothing,
  // exactly as in Magpie; only registered providers are printed. With
  // the empty scratch registry exactly the eight slot-1 providers print.
  for (const [name, plugin] of Object.entries(plugins).filter(([name]) => name !== "default")) {
    const hooks = await plugin({})
    if (!hooks?.auth?.provider) continue
    try {
      const cfg = {}
      await hooks.config(cfg)
      console.log(`${name}: id=${hooks.auth.provider}, auth=${hooks.auth.methods[0].type}, methods=${hooks.auth.methods.length}, initial-models=${Object.keys(cfg.provider[hooks.auth.provider].models).length}; live chat not verified`)
    } finally { await hooks.dispose() }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
