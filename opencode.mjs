// OpenCode 1.x / Magpie V1 face: exactly seven named provider
// functions and NO default export. Magpie's loader treats a default
// {id, server} (or {id, setup}) object as the single plugin and
// ignores named exports, which hid all seven providers live
// ("no plugin signs in to arena", Magpie 0.1.6914). OpenCode 2.x
// loads exports["./server"] (opencode2.mjs) for its default
// {id, setup}; Magpie tries ./server first, finds no V1 plugin
// there, then loads this main/root entry and calls all seven.
export {
  InfinallAuthPlugin, ArenaAuthPlugin, G4FPlugin, AskAIPlugin,
  DuckAIPlugin, GemmaPlugin, T3ChatPlugin
} from "./index.mjs"
