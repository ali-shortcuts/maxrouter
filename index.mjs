import { defineBrowserProvider } from "./src/browser/provider.mjs"
import { SITES } from "./src/browser/sites.mjs"
import { buildInfo, banner } from "./src/core/version.mjs"

export const InfinallAuthPlugin = defineBrowserProvider("infinall")
export const ArenaAuthPlugin = defineBrowserProvider("arena")
export const G4FPlugin = defineBrowserProvider("g4f")
export const AskAIPlugin = defineBrowserProvider("askai")
export const DuckAIPlugin = defineBrowserProvider("duckai")
export const GemmaPlugin = defineBrowserProvider("gemma")
export const T3ChatPlugin = defineBrowserProvider("t3-chat")

// Browser-only surface. The pre-browser-bridge direct-HTTP/token stack
// (transport, session codecs, SSE protocol parsers, credential vaults)
// was removed in 6.1.0: it contradicted the mandatory browser-only
// policy in AGENTS.md and shipped as a working escape hatch.
export { SITES, defineBrowserProvider, buildInfo, banner }
