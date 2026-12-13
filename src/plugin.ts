// The OpenCode 2.x adapter is the canonical runtime implementation.
// Keep this TypeScript build entry as a thin compatibility surface; do not
// duplicate provider state. Explicit signatures keep emitted declarations
// independent of the untyped .mjs re-export, so strict TypeScript
// consumers do not require allowJs/skipLibCheck.
// @ts-ignore The JavaScript entry intentionally has no TypeScript declarations.
import runtime from "../opencode2.mjs";

export interface MultiversePlugin {
  id: string;
  setup: (ctx: unknown) => Promise<unknown>;
}

export const id: string = runtime.id;
export const setup: MultiversePlugin["setup"] = runtime.setup;
const plugin: MultiversePlugin = { id, setup };
export default plugin;
