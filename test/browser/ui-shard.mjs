// MAXROUTER_UI_SHARD=i/N validation, imported first by ui.node.mjs
// so an invalid value fails before any other module loads (H21-8:
// a set-but-invalid shard must never silently run every test; a
// typo'd CI shard would duplicate the whole file on one runner and
// mask the missing shard coverage). Unset runs every test locally.
const raw = process.env.MAXROUTER_UI_SHARD || ""
const match = /^(\d+)\/(\d+)$/.exec(raw)
export const uiShard = match && Number(match[1]) >= 1
  && Number(match[1]) <= Number(match[2])
  ? match : null
if (raw && !uiShard)
  throw new Error(`MAXROUTER_UI_SHARD=${JSON.stringify(raw)} is invalid: expected i/N with 1 <= i <= N; unset it to run every test locally`)
