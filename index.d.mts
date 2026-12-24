// Host plugin function: called by Magpie/OpenCode 1.x with the host
// input and per-plugin options; resolves to the hooks object (empty
// {} registers nothing, e.g. an absent/disabled account slot).
export type MaxRouterPluginFunction = (
  input: unknown, options?: Record<string, unknown>,
) => Promise<Record<string, unknown>>
export declare const InfinallAuthPlugin: MaxRouterPluginFunction
export declare const ArenaAuthPlugin: MaxRouterPluginFunction
export declare const G4FPlugin: MaxRouterPluginFunction
export declare const AskAIPlugin: MaxRouterPluginFunction
export declare const DuckAIPlugin: MaxRouterPluginFunction
export declare const GemmaPlugin: MaxRouterPluginFunction
export declare const T3ChatPlugin: MaxRouterPluginFunction
export declare const DeepSeekChatPlugin: MaxRouterPluginFunction
export declare const DuckAIAccount2Plugin: MaxRouterPluginFunction
export declare const DuckAIAccount3Plugin: MaxRouterPluginFunction
export declare const DuckAIAccount4Plugin: MaxRouterPluginFunction
export declare const DuckAIAccount5Plugin: MaxRouterPluginFunction
export declare const G4FAccount2Plugin: MaxRouterPluginFunction
export declare const G4FAccount3Plugin: MaxRouterPluginFunction
export declare const G4FAccount4Plugin: MaxRouterPluginFunction
export declare const G4FAccount5Plugin: MaxRouterPluginFunction
export declare const AskAIAccount2Plugin: MaxRouterPluginFunction
export declare const AskAIAccount3Plugin: MaxRouterPluginFunction
export declare const AskAIAccount4Plugin: MaxRouterPluginFunction
export declare const AskAIAccount5Plugin: MaxRouterPluginFunction
export declare const T3ChatAccount2Plugin: MaxRouterPluginFunction
export declare const T3ChatAccount3Plugin: MaxRouterPluginFunction
export declare const T3ChatAccount4Plugin: MaxRouterPluginFunction
export declare const T3ChatAccount5Plugin: MaxRouterPluginFunction
export declare const GemmaAccount2Plugin: MaxRouterPluginFunction
export declare const GemmaAccount3Plugin: MaxRouterPluginFunction
export declare const GemmaAccount4Plugin: MaxRouterPluginFunction
export declare const GemmaAccount5Plugin: MaxRouterPluginFunction
export declare const InfinallAccount2Plugin: MaxRouterPluginFunction
export declare const InfinallAccount3Plugin: MaxRouterPluginFunction
export declare const InfinallAccount4Plugin: MaxRouterPluginFunction
export declare const InfinallAccount5Plugin: MaxRouterPluginFunction
export declare const ArenaAccount2Plugin: MaxRouterPluginFunction
export declare const ArenaAccount3Plugin: MaxRouterPluginFunction
export declare const ArenaAccount4Plugin: MaxRouterPluginFunction
export declare const ArenaAccount5Plugin: MaxRouterPluginFunction
export declare const DeepSeekAccount2Plugin: MaxRouterPluginFunction
export declare const DeepSeekAccount3Plugin: MaxRouterPluginFunction
export declare const DeepSeekAccount4Plugin: MaxRouterPluginFunction
export declare const DeepSeekAccount5Plugin: MaxRouterPluginFunction
export declare function accountSitePlugins(registry: unknown): MaxRouterPluginFunction[]
export declare function accountSlotPlugin(siteId: string, slot: number): MaxRouterPluginFunction
export declare function legacySitePlugin(siteId: string): MaxRouterPluginFunction
export declare function projectModelRecords(list: unknown, providerID: string, now?: number, expectedAccountId?: string | null): Array<Record<string, unknown>>
export declare const SITES: ReadonlyArray<Record<string, unknown>>
export declare function defineBrowserProvider(...args: unknown[]): unknown
export declare const buildInfo: Record<string, unknown>
export declare const banner: string
