// Offline package registration check. Does not launch a browser or connect.
import * as plugins from "../opencode.mjs"
// opencode.mjs carries the eight legacy V1/Magpie provider functions
// plus 32 predeclared per-account slot functions (slots 2-5). A slot
// with no enabled account returns empty hooks and registers nothing,
// exactly as in Magpie; only registered providers are printed.
for (const [name, plugin] of Object.entries(plugins).filter(([name]) => name !== "default")) {
  const hooks = await plugin({})
  if (!hooks?.auth?.provider) continue
  try {
    const cfg = {}
    await hooks.config(cfg)
    console.log(`${name}: id=${hooks.auth.provider}, auth=${hooks.auth.methods[0].type}, methods=${hooks.auth.methods.length}, initial-models=${Object.keys(cfg.provider[hooks.auth.provider].models).length}; live chat not verified`)
  } finally { await hooks.dispose() }
}
