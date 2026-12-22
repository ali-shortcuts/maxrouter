// The OpenCode 2.x adapter is the canonical runtime implementation.
// Real 2.6.4 loads the package "./server" entrypoint (opencode2.mjs)
// for its default {id, setup}; the root entry (opencode.mjs) carries
// only the named V1/Magpie provider functions. This build entry
// mirrors the 2.x default for TS consumers.
// Keep this TypeScript build entry as a thin compatibility surface; do not
// duplicate provider state. The runtime it re-exports carries the shared
// host contract: scoped ui2- model ids on the legacy site entries
// (legacy migrated once with verifiable scope; account-bound entries
// from accountSitePlugins advertise ui3- ids on their account
// route), exact site-label model names with tool_call
// downgrade after >=2 marker failures, F11 sentinel headers for invalid
// session/agent identity, stall form notification with checkpoint id,
// and fail-closed auxiliary kinds (compaction is host-local, never a
// website turn). Explicit signatures keep emitted declarations
// independent of the untyped .mjs re-export, so strict TypeScript
// consumers do not require allowJs/skipLibCheck.
// @ts-ignore The JavaScript entry intentionally has no TypeScript declarations.
import runtime from "../opencode2.mjs";

export interface MaxRouterPlugin {
  id: string;
  setup: (ctx: unknown) => Promise<unknown>;
}

export const id: string = runtime.id;
export const setup: MaxRouterPlugin["setup"] = runtime.setup;
const plugin: MaxRouterPlugin = { id, setup };
export default plugin;

/** Pre-rename type name, kept as a compatibility alias. */
export type MultiversePlugin = MaxRouterPlugin;
