import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { profileRoot } from "./profiles.mjs"

// Local diagnostics log for the structural error sniffer (ui.mjs
// captureStructuralSnapshot). One JSON line per layout/send/dispatch
// failure, bounded rotation, so the owner can send ONE file instead
// of screenshots and the next fix reads evidence, not guesses.
//
// Location: <profileRoot>/diagnostics/<site>.jsonl, i.e. by default
// ~/.local/share/maxrouter/browser/diagnostics/ (legacy installs keep ~/.local/share/opencode-multiverse-auth/browser/)
// (MAXROUTER_BROWSER_DIR overrides the root, as for profiles).
//
// Privacy bounds: entries carry only the sanitized structural
// snapshot (control roles/labels/types/testids, sizes, position
// buckets, counts, viewport, stage, error code, timestamp, site id).
// Never page text, prompt text, composer value, URLs, chat IDs,
// profile IDs, cookies or tokens. See docs/DIAGNOSTICS.md.
export const DIAGNOSTICS_MAX_ENTRIES = 50
// Runtime state counts (queue/lane/gate/pool sizes) are the evidence
// that names an exhaustion wedge — a probe queued behind a challenge
// gate or a full lane never reaches a page, so it has no structural
// snapshot. Numeric counts only, fixed keys; anything else dropped.
const STATE_KEYS = ["laneActive", "laneWaiters", "gatePages", "entries", "warmPages", "uncertain", "pages", "queueDepth"]
export function sanitizedStateCounts(state) {
  if (!state || typeof state !== "object") return null
  const counts = {}
  for (const key of STATE_KEYS) {
    const value = state[key]
    if (Number.isFinite(value) && value >= 0) counts[key] = Math.min(100_000, Math.round(value))
  }
  return Object.keys(counts).length ? counts : null
}
export function diagnosticsLogPath(siteId, { root = profileRoot() } = {}) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(siteId || ""))) throw new Error("INVALID_DIAGNOSTICS_SITE")
  return join(root, "diagnostics", `${siteId}.jsonl`)
}
export async function appendDiagnosticsLog(siteId, snapshot, { root, maxEntries = DIAGNOSTICS_MAX_ENTRIES } = {}) {
  const path = diagnosticsLogPath(siteId, root ? { root } : {})
  const entry = JSON.stringify({
    at: new Date().toISOString(), site: siteId,
    stage: snapshot?.stage ?? null, code: snapshot?.code ?? null,
    viewport: snapshot?.viewport ?? null, counts: snapshot?.counts ?? {},
    challenge: snapshot?.challenge ?? null,
    state: sanitizedStateCounts(snapshot?.state),
    composer: snapshot?.composer ?? null, buttons: snapshot?.buttons ?? []
  })
  await mkdir(join(path, ".."), { recursive: true, mode: 0o700 })
  let lines = []
  try {
    lines = (await readFile(path, "utf8")).split("\n").filter(Boolean)
      .filter((line) => { try { JSON.parse(line); return true } catch { return false } })
  } catch (error) { if (error?.code !== "ENOENT") throw error }
  lines = [...lines.slice(-(maxEntries - 1)), entry]
  await writeFile(path, `${lines.join("\n")}\n`, { mode: 0o600 })
  return path
}
