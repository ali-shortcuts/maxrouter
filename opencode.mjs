// OpenCode 1.x / Magpie V1 face: the eight legacy named provider
// functions plus 32 predeclared per-account slot functions (eight
// sites x slots 2-5), and NO default export. Magpie's loader treats
// a default {id, server} (or {id, setup}) object as the single
// plugin and ignores named exports, which hid all eight providers
// live ("no plugin signs in to arena", Magpie 0.1.6914). OpenCode
// 2.x loads exports["./server"] (opencode2.mjs) for its default
// {id, setup}; Magpie tries ./server first, finds no V1 plugin
// there, then loads this main/root entry and calls every export.
//
// Export names are static (ESM), values are dynamic: each slot
// function reads the account registry when called and returns that
// account's bound plugin, or empty hooks {} when the slot is absent
// or disabled — no fake provider or sign-in is registered then.
// Slot 1 keeps the legacy eight routes while it is enabled; once an
// account registry exists, a disabled/removed/absent slot 1 registers
// no legacy entry (legacy-only installs are unchanged).
export {
  InfinallAuthPlugin, ArenaAuthPlugin, G4FPlugin, AskAIPlugin,
  DuckAIPlugin, GemmaPlugin, T3ChatPlugin, DeepSeekChatPlugin,
  DuckAIAccount2Plugin, DuckAIAccount3Plugin,
  DuckAIAccount4Plugin, DuckAIAccount5Plugin,
  G4FAccount2Plugin, G4FAccount3Plugin,
  G4FAccount4Plugin, G4FAccount5Plugin,
  AskAIAccount2Plugin, AskAIAccount3Plugin,
  AskAIAccount4Plugin, AskAIAccount5Plugin,
  T3ChatAccount2Plugin, T3ChatAccount3Plugin,
  T3ChatAccount4Plugin, T3ChatAccount5Plugin,
  GemmaAccount2Plugin, GemmaAccount3Plugin,
  GemmaAccount4Plugin, GemmaAccount5Plugin,
  InfinallAccount2Plugin, InfinallAccount3Plugin,
  InfinallAccount4Plugin, InfinallAccount5Plugin,
  ArenaAccount2Plugin, ArenaAccount3Plugin,
  ArenaAccount4Plugin, ArenaAccount5Plugin,
  DeepSeekAccount2Plugin, DeepSeekAccount3Plugin,
  DeepSeekAccount4Plugin, DeepSeekAccount5Plugin
} from "./index.mjs"
