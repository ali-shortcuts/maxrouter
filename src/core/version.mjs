// @ts-check
// src/core/version.mjs
//
// One place that answers "what am I running". Without this, a bug report says
// "the plugin is broken" and there is no way to tell a stale build from a new
// one, or Bun from Node, which is where most differences have come from.

import { readFileSync } from "node:fs"

/**
 * @typedef {Object} BuildInfo
 * @property {string} version two-number display version (owner rule)
 * @property {string} runtime
 * @property {string} runtimeVersion
 * @property {string} node
 */

/** @type {BuildInfo | null} */
let cached = null

/**
 * buildInfo() -> { version, runtime, runtimeVersion, node }
 *
 * Read once and cached: this runs on every log line that carries it.
 *
 * @returns {BuildInfo}
 */
/**
 * displayVersion(internal) -> two-number user-visible version.
 * Owner rule: the display form is ALWAYS the first two numeric
 * components, whatever the internal patch component is, so a
 * future 0.3.1 package still displays "0.3", never three numbers.
 * Non-numeric input stays "unknown" rather than guessing.
 */
export function displayVersion(internal) {
  const match = /^(\d+)\.(\d+)(?:\.\d+)?(?:[-+].*)?$/
    .exec(String(internal ?? "").trim())
  return match ? `${match[1]}.${match[2]}` : "unknown"
}

export function buildInfo() {
  if (cached) return cached

  // package.json is the single version source of truth. The generated
  // literal is only a fallback: a stale leftover from an interrupted pack
  // must never shadow the real version.
  let version = "unknown"
  try {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
    version = String(pkg.version || "unknown")
  } catch {}
  if (version === "unknown") {
    try {
      const source = readFileSync(new URL("./version.generated.mjs", import.meta.url), "utf8")
      const match = /^export default "([0-9A-Za-z.+-]+)"\s*$/.exec(source)
      if (match) version = match[1]
    } catch {}
  }

  // Bun is not a standard global; read it through a cast so the checker
  // does not need a Bun type declaration.
  const bun = /** @type {{ Bun?: { version?: string } }} */ (globalThis).Bun
  const isBun = typeof bun !== "undefined"
  const info = {
    // Owner rule (2026-12-20): every user-visible version is two
    // numbers (0.2, 0.3, ..., 1.0) — tags, titles, docs, UI,
    // changelog. package.json keeps the three-part semver form only
    // because npm tooling requires it; it is never displayed and
    // never leaves this module (no internalVersion field: buildInfo
    // is a public export, so the three-part form must not ride it).
    version: displayVersion(version),
    runtime: isBun ? "bun" : "node",
    runtimeVersion: isBun ? String(bun?.version || "?") : String(process.versions?.node || "?"),
    node: String(process.versions?.node || "?")
  }
  cached = info
  return info
}

/** banner() -> "maxrouter/0.2 bun 1.4.5" — safe to log. */
export function banner() {
  const b = buildInfo()
  return `maxrouter/${b.version} ${b.runtime} ${b.runtimeVersion}`
}
